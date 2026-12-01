package server

import (
	"context"
	"net/http"

	"k6-bedrock-dashboard/backend/internal/k8s"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/utils/ptr"
)

const managedByLabel = "app.kubernetes.io/managed-by"
const managedByStratos = "stratos"

func managedLabels() map[string]string {
	return map[string]string{"k6s": "enabled", managedByLabel: managedByStratos}
}

func managedResource(object metav1.Object) bool {
	return object.GetLabels()[managedByLabel] == managedByStratos
}

func ownedResourceOptions(object metav1.Object) metav1.DeleteOptions {
	preconditions := &metav1.Preconditions{UID: ptr.To(object.GetUID())}
	if version := object.GetResourceVersion(); version != "" {
		preconditions.ResourceVersion = ptr.To(version)
	}
	return metav1.DeleteOptions{
		Preconditions:     preconditions,
		PropagationPolicy: ptr.To(metav1.DeletePropagationBackground),
	}
}

func ownedResourceError(w http.ResponseWriter, err error) {
	switch {
	case err == nil, apierrors.IsNotFound(err), apierrors.IsForbidden(err):
		http.Error(w, "test resource not found", http.StatusNotFound)
	case apierrors.IsConflict(err):
		http.Error(w, "test resource changed, refresh and retry", http.StatusConflict)
	default:
		http.Error(w, "could not access the test resource", http.StatusBadGateway)
	}
}

// A pod has to belong to a real Job with the expected UID, rather than just
// using a name or a caller-supplied label that resembles a test pod.
func ownedRunnerPod(ctx context.Context, client *k8s.EKSClusterClient, pod *corev1.Pod) bool {
	ref := metav1.GetControllerOf(pod)
	if ref == nil || ref.APIVersion != "batch/v1" || ref.Kind != "Job" || ref.UID == "" {
		return false
	}
	job, err := client.Clientset.BatchV1().Jobs(pod.Namespace).Get(ctx, ref.Name, metav1.GetOptions{})
	return err == nil && job.UID == ref.UID && ownedRunnerJob(ctx, client, job)
}

func ownedRunnerJob(ctx context.Context, client *k8s.EKSClusterClient, job *batchv1.Job) bool {
	if managedResource(job) {
		return true
	}
	ref := metav1.GetControllerOf(job)
	if ref == nil || ref.UID == "" {
		return false
	}
	switch {
	case ref.APIVersion == "batch/v1" && ref.Kind == "CronJob":
		parent, err := client.Clientset.BatchV1().CronJobs(job.Namespace).Get(ctx, ref.Name, metav1.GetOptions{})
		return err == nil && parent.UID == ref.UID && managedResource(parent)
	case ref.APIVersion == "k6.io/v1alpha1" && (ref.Kind == "TestRun" || ref.Kind == "K6") && client.DynamicClient != nil:
		gvr := k8s.GetK6TestRunGVR()
		if ref.Kind == "K6" {
			gvr = k8s.GetK6GVR()
		}
		parent, err := client.DynamicClient.Resource(gvr).Namespace(job.Namespace).Get(ctx, ref.Name, metav1.GetOptions{})
		return err == nil && parent.GetUID() == ref.UID && managedResource(parent)
	default:
		return false
	}
}

// Keep responses safe for read roles. Relaunches use the server-side object.
func visibleTestRun(run *unstructured.Unstructured) map[string]any {
	result := run.DeepCopy()
	spec := make(map[string]any)
	for _, fields := range [][]string{
		{"parallelism"}, {"script", "configMap", "name"}, {"script", "configMap", "file"},
		{"runner", "image"}, {"runner", "resources", "limits", "cpu"}, {"runner", "resources", "limits", "memory"},
	} {
		if value, found, _ := unstructured.NestedFieldNoCopy(result.Object, append([]string{"spec"}, fields...)...); found {
			_ = unstructured.SetNestedField(spec, value, fields...)
		}
	}
	annotations := result.GetAnnotations()
	result.SetAnnotations(nil)
	if displayName := annotations["k6s/run-name"]; displayName != "" {
		result.SetAnnotations(map[string]string{"k6s/run-name": displayName})
	}
	result.Object["spec"] = spec
	return result.Object
}

func runnerPodLabels() map[string]string {
	return map[string]string{"k6s": "enabled", "stratos.io/runner": "true"}
}

func isOwnedCronJobRun(ctx context.Context, client *k8s.EKSClusterClient, job *batchv1.Job) bool {
	ref := metav1.GetControllerOf(job)
	return ref != nil && ref.APIVersion == "batch/v1" && ref.Kind == "CronJob" && ownedRunnerJob(ctx, client, job)
}
