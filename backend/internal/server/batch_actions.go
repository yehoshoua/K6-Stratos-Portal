package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"path"
	"strings"
	"time"

	"k6-bedrock-dashboard/backend/internal/k8s"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
)

func (s *Server) handleEditBatchCronJob(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CronExpression string `json:"cronExpression"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil {
		s.writeError(w, 400, "invalid schedule")
		return
	}
	if _, err := cronParser.Parse(body.CronExpression); err != nil {
		s.writeError(w, 400, "invalid cron expression")
		return
	}
	id, name := r.PathValue("id"), r.PathValue("name")
	namespace := r.URL.Query().Get("namespace")
	if namespace == "" {
		namespace = "default"
	}
	client, mock, err := s.getClusterClient(id)
	if err != nil {
		ownedResourceError(w, err)
		return
	}
	if mock {
		writeJSON(w, map[string]bool{"ok": true})
		return
	}
	cronjobs := client.Clientset.BatchV1().CronJobs(namespace)
	job, err := cronjobs.Get(r.Context(), name, metav1.GetOptions{})
	if err != nil || !managedResource(job) {
		ownedResourceError(w, err)
		return
	}
	if job.Spec.Suspend == nil || !*job.Spec.Suspend {
		pod, _, err := approvedBatchPod(r.Context(), client, s.storedCluster(id), namespace, &job.Spec.JobTemplate.Spec.Template.Spec)
		if err != nil {
			s.writeError(w, 412, err.Error())
			return
		}
		job.Spec.JobTemplate.Spec.Template.Spec = pod
		job.Spec.JobTemplate.Spec.Template.Labels = runnerPodLabels()
	}
	job.Spec.Schedule = body.CronExpression
	if _, err := cronjobs.Update(r.Context(), job, metav1.UpdateOptions{}); err != nil {
		ownedResourceError(w, err)
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) relaunchBatch(w http.ResponseWriter, r *http.Request, client *k8s.EKSClusterClient, id, namespace, name, kind string) {
	ctx := r.Context()
	var source *batchv1.JobSpec
	switch kind {
	case "Job":
		job, err := client.Clientset.BatchV1().Jobs(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil || !(managedResource(job) || isOwnedCronJobRun(ctx, client, job)) {
			ownedResourceError(w, err)
			return
		}
		source = &job.Spec
	case "CronJob":
		job, err := client.Clientset.BatchV1().CronJobs(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil || !managedResource(job) {
			ownedResourceError(w, err)
			return
		}
		source = &job.Spec.JobTemplate.Spec
	}
	pod, script, err := approvedBatchPod(ctx, client, s.storedCluster(id), namespace, &source.Template.Spec)
	if err != nil {
		s.writeError(w, 412, err.Error())
		return
	}
	subject := s.buildTestLaunchSubject(id, namespace, name, script, "", nil, r.Header.Get("X-User-Name"))
	if err := deterministicGuard(subject); err != nil {
		s.writeError(w, 412, err.Error())
		return
	}
	rerun := &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{Namespace: namespace, GenerateName: sanitizeDNSLabel(name, 45) + "-run-", Labels: managedLabels()},
		Spec: batchv1.JobSpec{
			Parallelism: ptr.To(int32(1)),
			Template:    corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: runnerPodLabels()}, Spec: pod},
		},
	}
	result, err := client.Clientset.BatchV1().Jobs(namespace).Create(ctx, rerun, metav1.CreateOptions{})
	if err != nil {
		ownedResourceError(w, err)
		return
	}
	s.recordExecution(jobExecution(s.historyTarget(id, namespace), result, time.Now()))
	writeJSON(w, s.mapJobToUI(result))
}

// Rebuild a Job from its stored template without returning credentials to the
// browser or granting the template the right to add arbitrary pod fields.
func approvedBatchPod(ctx context.Context, client *k8s.EKSClusterClient, cluster *ClusterConfig, namespace string, source *corev1.PodSpec) (corev1.PodSpec, string, error) {
	var result corev1.PodSpec
	if cluster == nil || len(source.Containers) != 1 {
		return result, "", errors.New("stored test does not have a single Stratos runner")
	}
	runner := source.Containers[0]
	if runner.Name != "k6-runner" || len(runner.Args) < 2 || runner.Args[0] != "run" ||
		path.Dir(runner.Args[1]) != "/script" || len(runner.Command) != 0 {
		return result, "", errors.New("stored runner is not a supported Stratos Job")
	}
	grant, err := runnerPermission(cluster.ID, namespace, source.ServiceAccountName)
	if err != nil {
		return result, "", err
	}
	image, err := approvedRunnerImage(cluster, grant, runner.Image)
	if err != nil {
		return result, "", err
	}
	if err := approveRunnerEnvironment(grant, runner.Env); err != nil {
		return result, "", err
	}
	if err := checkOutputArguments(strings.Join(runner.Args[2:], " ")); err != nil {
		return result, "", err
	}
	script := ""
	for _, volume := range source.Volumes {
		if volume.ConfigMap == nil || (volume.Name != "script-volume" && volume.Name != "dataset-volume" && volume.Name != localPayloadVolumeName) {
			continue
		}
		cm, err := client.Clientset.CoreV1().ConfigMaps(namespace).Get(ctx, volume.ConfigMap.Name, metav1.GetOptions{})
		if err != nil || !managedResource(cm) {
			return result, "", errors.New("stored test references an unavailable or unapproved ConfigMap")
		}
		if volume.Name == "script-volume" {
			script = cm.Data[path.Base(runner.Args[1])]
		}
		result.Volumes = append(result.Volumes, corev1.Volume{Name: volume.Name, VolumeSource: corev1.VolumeSource{ConfigMap: volume.ConfigMap}})
	}
	if script == "" {
		return result, "", errors.New("stored test script is missing")
	}
	mounts := make([]corev1.VolumeMount, 0, len(runner.VolumeMounts))
	for _, mount := range runner.VolumeMounts {
		for _, volume := range result.Volumes {
			if mount.Name == volume.Name {
				mounts = append(mounts, corev1.VolumeMount{Name: mount.Name, MountPath: mount.MountPath, SubPath: mount.SubPath, ReadOnly: true})
				break
			}
		}
	}
	if len(source.InitContainers) != 0 {
		image, payloads, err := approvedStoredS3Payloads(cluster, namespace, grant.ServiceAccount, source.InitContainers)
		if err != nil {
			return result, "", err
		}
		volume, s3Mounts, init := s3PayloadMounts(image, payloads)
		result.Volumes = append(result.Volumes, volume)
		result.InitContainers = init
		mounts = append(mounts, s3Mounts...)
	}
	result.RestartPolicy = corev1.RestartPolicyNever
	result.ServiceAccountName = grant.ServiceAccount
	result.AutomountServiceAccountToken = ptr.To(grant.KubernetesAPI)
	result.SecurityContext = restrictedPodContext()
	result.Containers = []corev1.Container{{
		Name: runner.Name, Image: image, Args: runner.Args, Env: runner.Env, VolumeMounts: mounts,
		Resources: runner.Resources, SecurityContext: restrictedContainerContext(),
	}}
	return result, script, nil
}

// Read the stored object references only. The initializer command, image,
// environment and volumes are regenerated from current platform settings.
func approvedStoredS3Payloads(cluster *ClusterConfig, namespace, account string, init []corev1.Container) (string, []normalizedTestPayload, error) {
	image, grants := s3PayloadConfig()
	invalid := errors.New("stored S3 payloads require a fresh launch from the wizard")
	if !digestImage.MatchString(image) || len(init) > maxS3Payloads {
		return "", nil, invalid
	}
	refs := make([]testPayload, 0, len(init))
	for _, container := range init {
		if !strings.HasPrefix(container.Name, "stratos-s3-payload-") || len(container.Args) < 5 {
			return "", nil, invalid
		}
		alias, ok := strings.CutPrefix(container.Args[0], "/payload-store/")
		if !ok || !safePayloadName.MatchString(alias) {
			return "", nil, invalid
		}
		values := make(map[string]string)
		for _, argument := range container.Args[2:] {
			key, value, ok := strings.Cut(argument, "=")
			if _, exists := values[key]; !ok || exists {
				return "", nil, invalid
			}
			values[key] = value
		}
		if !onlyFields(values, "--bucket", "--key", "--region", "--version-id", "--expected-bucket-owner") {
			return "", nil, invalid
		}
		ref := testPayloadSource{Type: "s3", Bucket: values["--bucket"], Key: values["--key"], Region: values["--region"], VersionID: values["--version-id"]}
		owner, allowed := s3PayloadOwner(grants, workspaceID(cluster.WorkspaceID), cluster.ID, namespace, account, ref)
		if !allowed || owner != values["--expected-bucket-owner"] || validateS3PayloadSource(ref) != nil {
			return "", nil, invalid
		}
		ref.BucketOwner = owner
		refs = append(refs, testPayload{ID: alias, Alias: alias, Source: ref})
	}
	payloads, err := normalizeTestPayloads(workloadRequest{PayloadVersion: testPayloadVersion, Payloads: refs})
	return image, payloads, err
}
