package server

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
)

const maxS3PayloadBytes = 64 << 20
const s3PayloadVolumeName = "stratos-s3-payloads"

func s3PayloadMounts(image string, payloads []normalizedTestPayload) (corev1.Volume, []corev1.VolumeMount, []corev1.Container) {
	size := resource.NewQuantity(int64(len(payloads))*maxS3PayloadBytes, resource.BinarySI)
	volume := corev1.Volume{Name: s3PayloadVolumeName, VolumeSource: corev1.VolumeSource{
		EmptyDir: &corev1.EmptyDirVolumeSource{SizeLimit: size},
	}}
	mounts := make([]corev1.VolumeMount, 0, len(payloads))
	containers := make([]corev1.Container, 0, len(payloads))
	for i, payload := range payloads {
		mounts = append(mounts, corev1.VolumeMount{Name: volume.Name, MountPath: payload.MountPath, SubPath: payload.Alias, ReadOnly: true})
		container := s3PayloadProbeContainer(i, image, payload.Source)
		container.Name = fmt.Sprintf("stratos-s3-payload-%d", i)
		// HEAD checks size and If-Match prevents downloading a changed object.
		const command = `dest="$1"; limit="$2"; shift 2
fail() { printf '%s\n' "$1" >&2; exit 1; }
metadata=$(aws s3api head-object --no-cli-pager --query '[ContentLength,ETag]' --output text "$@" 2>/dev/null) || fail "S3 payload metadata is unavailable to the runner"
IFS="$(printf '\t')" read -r size etag <<EOF
$metadata
EOF
case "$size" in ''|*[!0-9]*) fail "S3 payload size is unavailable" ;; esac
[ "$size" -le "$limit" ] && [ -n "$etag" ] || fail "S3 payload exceeds the size limit or lacks an ETag"
if [ "$size" -gt 0 ]; then
  set -- "--range=bytes=0-$((size-1))" "$@"
fi
aws s3api get-object --no-cli-pager --if-match="$etag" "$@" "$dest" >/dev/null 2>&1 || fail "S3 payload download failed or the object changed"`
		container.Command = []string{"/bin/sh", "-c", command, "download-s3-payload"}
		container.Args = append([]string{"/payload-store/" + payload.Alias, strconv.Itoa(maxS3PayloadBytes)}, container.Args...)
		container.VolumeMounts = []corev1.VolumeMount{{Name: volume.Name, MountPath: "/payload-store"}}
		containers = append(containers, container)
	}
	return volume, mounts, containers
}

func appendTestRunPayloadMounts(spec map[string]interface{}, volumes []corev1.Volume, mounts []corev1.VolumeMount, containers []corev1.Container) error {
	if _, exists := spec["initializer"]; exists {
		return fmt.Errorf("test payloads require the TestRun initializer to inherit runner settings")
	}
	runner, ok := spec["runner"].(map[string]interface{})
	if !ok {
		return fmt.Errorf("test payloads require TestRun runner settings")
	}
	for _, field := range []string{"volumes", "volumeMounts", "initContainers"} {
		entries, ok := runner[field].([]interface{})
		if !ok && runner[field] != nil {
			return fmt.Errorf("invalid TestRun runner %s", field)
		}
		for _, entry := range entries {
			data, _ := entry.(map[string]interface{})
			name, _ := data["name"].(string)
			path, _ := data["mountPath"].(string)
			if name == s3PayloadVolumeName || name == localPayloadVolumeName || strings.HasPrefix(name, "stratos-s3-payload-") ||
				path == testPayloadMountRoot || strings.HasPrefix(path, testPayloadMountRoot+"/") {
				return fmt.Errorf("TestRun runner %s conflicts with test payloads", field)
			}
		}
	}
	injected := map[string]interface{}{"volumes": volumes, "volumeMounts": mounts}
	if len(containers) > 0 {
		// The operator exposes a smaller InitContainer type than Kubernetes.
		init := make([]map[string]interface{}, 0, len(containers))
		for _, container := range containers {
			init = append(init, map[string]interface{}{
				"name": container.Name, "image": container.Image, "command": container.Command,
				"args": container.Args, "env": container.Env, "volumeMounts": container.VolumeMounts,
				"resources": container.Resources,
			})
		}
		injected["initContainers"] = init
	}
	for field, value := range injected {
		data, err := json.Marshal(value)
		if err != nil {
			return err
		}
		var additions []interface{}
		if err := json.Unmarshal(data, &additions); err != nil {
			return err
		}
		existing, _ := runner[field].([]interface{})
		runner[field] = append(existing, additions...)
	}
	return nil
}
