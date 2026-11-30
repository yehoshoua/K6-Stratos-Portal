package server

import (
	"context"
	"errors"
	"slices"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	clienttesting "k8s.io/client-go/testing"
)

func TestS3PayloadProbeRemovesPod(t *testing.T) {
	cases := []struct {
		name  string
		phase corev1.PodPhase
	}{
		{"success", corev1.PodSucceeded},
		{"denied", corev1.PodFailed},
		{"canceled", corev1.PodPending},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			client := fake.NewSimpleClientset()
			var name string
			client.PrependReactor("create", "pods", func(action clienttesting.Action) (bool, runtime.Object, error) {
				pod := action.(clienttesting.CreateAction).GetObject().(*corev1.Pod)
				name = pod.Name
				if action.GetNamespace() != "qa" || pod.Spec.ServiceAccountName != "test-runner" || pod.Spec.ActiveDeadlineSeconds == nil {
					t.Fatalf("unexpected probe pod: %#v", pod.Spec)
				}
				if !slices.Contains(pod.Spec.Containers[0].Args, "--version-id=immutable-v1") {
					t.Fatal("probe did not bind the selected object version")
				}
				pod.Status.Phase = tc.phase
				return false, nil, nil
			})
			if tc.name == "canceled" {
				client.PrependReactor("get", "pods", func(action clienttesting.Action) (bool, runtime.Object, error) {
					cancel()
					return false, nil, nil
				})
			}
			err := verifyS3PayloadAccess(ctx, client, "qa", "test-runner", "approved-image", []testPayloadSource{
				{Type: "s3", Bucket: "test-data", Key: "orders.json", Region: "eu-west-1", VersionID: "immutable-v1"},
			})
			if (err == nil) != (tc.name == "success") || (tc.name == "canceled" && !errors.Is(err, context.Canceled)) {
				t.Fatalf("unexpected probe result: %v", err)
			}
			if _, err := client.CoreV1().Pods("qa").Get(context.Background(), name, metav1.GetOptions{}); !apierrors.IsNotFound(err) {
				t.Fatalf("verification pod still exists: %v", err)
			}
		})
	}
}
