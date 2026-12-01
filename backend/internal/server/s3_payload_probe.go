package server

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/wait"
	"k8s.io/client-go/kubernetes"
	"k8s.io/utils/ptr"
)

// verifyS3PayloadAccess runs after policy and metadata validation. The image
// comes from platform configuration, and sources must already be authorized.
func verifyS3PayloadAccess(ctx context.Context, client kubernetes.Interface, namespace, serviceAccount, image string, sources []testPayloadSource) (err error) {
	if namespace == "" || serviceAccount == "" || image == "" || len(sources) == 0 {
		return fmt.Errorf("S3 access check requires a namespace, ServiceAccount, approved image and objects")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	pods := client.CoreV1().Pods(namespace)
	containers := make([]corev1.Container, 0, len(sources))
	for i, source := range sources {
		if source.Type != "s3" || source.Bucket == "" || source.Key == "" || source.Region == "" {
			return fmt.Errorf("S3 access check requires valid object references")
		}
		containers = append(containers, s3PayloadProbeContainer(i, image, source))
	}
	// A client-selected name lets cleanup run even if the API accepted the
	// Create but the response was lost. A random suffix isolates each probe.
	name := "stratos-s3-check-" + strings.ToLower(rand.Text())
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Labels: map[string]string{"stratos.io/runner": "true", "stratos.io/purpose": "s3-preflight"}},
		Spec: corev1.PodSpec{
			ServiceAccountName:            serviceAccount,
			AutomountServiceAccountToken:  ptr.To(false),
			SecurityContext:               restrictedPodContext(),
			RestartPolicy:                 corev1.RestartPolicyNever,
			ActiveDeadlineSeconds:         ptr.To(int64(50)),
			TerminationGracePeriodSeconds: ptr.To(int64(1)),
			InitContainers:                containers[:len(containers)-1],
			Containers:                    containers[len(containers)-1:],
		},
	}
	created, createErr := pods.Create(ctx, pod, metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(createErr) {
		return fmt.Errorf("could not allocate a unique S3 verification Pod")
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer stop()
		options := metav1.DeleteOptions{}
		if created != nil && created.UID != "" {
			options.Preconditions = &metav1.Preconditions{UID: &created.UID}
		}
		cleanupErr := wait.PollUntilContextCancel(cleanup, 500*time.Millisecond, true, func(ctx context.Context) (bool, error) {
			err := pods.Delete(ctx, name, options)
			switch {
			case apierrors.IsNotFound(err):
				return true, nil
			case apierrors.IsForbidden(err), apierrors.IsConflict(err):
				return false, err
			case err != nil:
				return false, nil
			}
			_, err = pods.Get(ctx, name, metav1.GetOptions{})
			return apierrors.IsNotFound(err), nil
		})
		if cleanupErr != nil {
			err = errors.Join(&s3PayloadFailure{"s3_cleanup", fmt.Sprintf("could not remove S3 verification Pod %s", name)}, err)
		}
	}()
	if createErr != nil {
		return fmt.Errorf("could not start S3 verification with the selected ServiceAccount")
	}
	err = wait.PollUntilContextCancel(ctx, time.Second, true, func(ctx context.Context) (bool, error) {
		status, err := pods.Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return false, fmt.Errorf("could not observe S3 verification Pod")
		}
		switch status.Status.Phase {
		case corev1.PodSucceeded:
			return true, nil
		case corev1.PodFailed:
			return false, &s3PayloadFailure{"s3_runner", "the selected ServiceAccount could not verify S3 object read access"}
		}
		return false, nil
	})
	if errors.Is(err, context.DeadlineExceeded) {
		return &s3PayloadFailure{"s3_timeout", "S3 verification Pod did not finish before the deadline"}
	}
	return err
}

func s3PayloadProbeContainer(index int, image string, source testPayloadSource) corev1.Container {
	object := []string{"--bucket=" + source.Bucket, "--key=" + source.Key, "--region=" + source.Region}
	if source.VersionID != "" {
		object = append(object, "--version-id="+source.VersionID)
	}
	if source.BucketOwner != "" {
		object = append(object, "--expected-bucket-owner="+source.BucketOwner)
	}
	// Try a single-byte read to check effective S3/KMS permissions.
	// For an empty object, HeadObject confirms the zero size before GetObject.
	const command = `aws s3api get-object --no-cli-pager --range bytes=0-0 "$@" /dev/null >/dev/null 2>&1 && exit 0
size=$(aws s3api head-object --no-cli-pager --query ContentLength --output text "$@" 2>/dev/null) || exit 1
[ "$size" = 0 ] || exit 1
exec aws s3api get-object --no-cli-pager "$@" /dev/null >/dev/null 2>&1`
	return corev1.Container{
		Name:    fmt.Sprintf("check-%d", index),
		Image:   image,
		Command: []string{"/bin/sh", "-c", command, "verify-s3"},
		Args:    object,
		Env: []corev1.EnvVar{
			{Name: "AWS_EC2_METADATA_DISABLED", Value: "true"},
			{Name: "AWS_MAX_ATTEMPTS", Value: "2"},
		},
		SecurityContext: &corev1.SecurityContext{
			AllowPrivilegeEscalation: ptr.To(false),
			Capabilities:             &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}},
			SeccompProfile:           &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
		},
		Resources: corev1.ResourceRequirements{
			Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("25m"), corev1.ResourceMemory: resource.MustParse("32Mi")},
			Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("250m"), corev1.ResourceMemory: resource.MustParse("128Mi")},
		},
	}
}
