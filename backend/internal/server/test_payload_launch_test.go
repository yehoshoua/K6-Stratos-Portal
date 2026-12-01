package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"k6-bedrock-dashboard/backend/internal/k8s"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	kubefake "k8s.io/client-go/kubernetes/fake"
	clienttesting "k8s.io/client-go/testing"
	"k8s.io/utils/ptr"
)

func TestWorkloadValidationBindsEnvironmentWithoutExposingValues(t *testing.T) {
	s, _ := securityServer(t)
	env := map[string]interface{}{"name": "TEST_TOKEN", "value": "sample-value-1"}
	request := workloadRequest{Name: "example", ScriptContent: "export default function () {}",
		Spec: map[string]interface{}{"runner": map[string]interface{}{"env": []interface{}{env}}}}
	initial, err := s.workloadSubject(context.Background(), "allowed", "qa", request, "editor")
	if err != nil {
		t.Fatal(err)
	}
	serialized, err := json.Marshal(initial.Payload)
	if err != nil || strings.Contains(string(serialized), "sample-value-1") {
		t.Fatalf("Guardian payload exposes the submitted value")
	}
	env["value"] = "sample-value-2"
	next, err := s.workloadSubject(context.Background(), "allowed", "qa", request, "editor")
	if err != nil {
		t.Fatal(err)
	}
	if initial.Payload["workloadFingerprint"] == next.Payload["workloadFingerprint"] {
		t.Fatal("the validation fingerprint did not bind environment values")
	}
}

func TestLaunchWithMixedPayloads(t *testing.T) {
	t.Chdir(t.TempDir())
	dir := filepath.Join("data", "uploads", "default")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "orders.csv"), []byte("sku,qty\nABC,1"), 0600); err != nil {
		t.Fatal(err)
	}
	s, mux := securityServer(t)
	t.Setenv("STRATOS_S3_PAYLOAD_IMAGE", defaultRunnerImage)
	t.Setenv("STRATOS_RUNNER_GRANTS", `[{"cluster":"allowed","namespace":"qa","serviceAccount":"runner"}]`)
	t.Setenv("STRATOS_S3_PAYLOAD_GRANTS", `[{"workspace":"default","cluster":"allowed","namespace":"qa","serviceAccount":"runner","bucket":"fixtures","region":"eu-west-1","prefix":"data/","owner":"123456789012"}]`)
	s.payloadMetadataClient = func(context.Context, *ClusterConfig, string) (s3MetadataClient, error) {
		return s3HeadFunc(func(*s3.HeadObjectInput) (*s3.HeadObjectOutput, error) {
			return &s3.HeadObjectOutput{ContentLength: aws.Int64(18), VersionId: aws.String("fixture-v1")}, nil
		}), nil
	}
	token := sessionFor(t, s, "editor")
	for _, kind := range []string{"job", "cronjob", "testrun", "failed-job", "denied-s3"} {
		t.Run(kind, func(t *testing.T) {
			kube := kubefake.NewSimpleClientset()
			dynamic := dynamicfake.NewSimpleDynamicClient(runtime.NewScheme())
			s.clientCache["allowed"] = &k8s.EKSClusterClient{Clientset: kube, DynamicClient: dynamic}
			resourceKind := kind
			kube.PrependReactor("create", "pods", func(action clienttesting.Action) (bool, runtime.Object, error) {
				pod := action.(clienttesting.CreateAction).GetObject().(*corev1.Pod)
				if pod.Spec.ServiceAccountName != "runner" || !slices.Contains(pod.Spec.Containers[0].Args, "--version-id=fixture-v1") {
					t.Fatalf("preflight used unexpected account or version: %#v", pod.Spec)
				}
				pod.Status.Phase = corev1.PodSucceeded
				if kind == "denied-s3" {
					pod.Status.Phase = corev1.PodFailed
				}
				return false, nil, nil
			})
			if kind == "failed-job" {
				resourceKind = "job"
				kube.PrependReactor("create", "jobs", func(clienttesting.Action) (bool, runtime.Object, error) {
					return true, nil, fmt.Errorf("simulated workload failure")
				})
			}
			if kind == "denied-s3" {
				resourceKind = "job"
			}
			request := workloadRequest{
				Name: "load-test", ResourceKind: resourceKind, CronExpression: "0 12 * * *",
				ScriptContent:  "export default function () {}",
				Spec:           map[string]interface{}{"parallelism": 1, "runner": map[string]interface{}{"serviceAccountName": "runner"}},
				DatasetFiles:   []string{"orders.csv"},
				PayloadVersion: 1,
				Payloads: []testPayload{
					{ID: "inline", Alias: "config.json", Source: testPayloadSource{Type: "inline", Content: ptr.To("{}"), MediaType: "application/json"}},
					{ID: "upload", Alias: "orders.csv", Source: testPayloadSource{Type: "upload", FileID: payloadUploadID("default", "orders.csv")}},
					{ID: "s3", Alias: "fixtures.json", Source: testPayloadSource{Type: "s3", Bucket: "fixtures", Region: "eu-west-1", Key: "data/fixtures.json"}},
				},
			}
			raw, err := json.Marshal(request)
			if err != nil {
				t.Fatal(err)
			}
			recorder := securityRequest(mux, http.MethodPost, "/api/k8s/clusters/allowed/crds?namespace=qa", token, string(raw))
			ctx := context.Background()
			pods, err := kube.CoreV1().Pods("qa").List(ctx, metav1.ListOptions{})
			if err != nil || len(pods.Items) != 0 {
				t.Fatalf("S3 verification Pod was left behind: %#v %v", pods, err)
			}
			maps, err := kube.CoreV1().ConfigMaps("qa").List(ctx, metav1.ListOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if kind == "failed-job" || kind == "denied-s3" {
				if recorder.Code < 400 || len(maps.Items) != 0 {
					t.Fatalf("failed launch left supporting resources: status=%d maps=%d", recorder.Code, len(maps.Items))
				}
				return
			}
			if recorder.Code != http.StatusOK {
				t.Fatalf("launch failed: %d %s", recorder.Code, recorder.Body.String())
			}
			var mounts []corev1.VolumeMount
			var init []corev1.Container
			switch resourceKind {
			case "job":
				job, err := kube.BatchV1().Jobs("qa").Get(ctx, request.Name, metav1.GetOptions{})
				if err != nil {
					t.Fatal(err)
				}
				mounts = job.Spec.Template.Spec.Containers[0].VolumeMounts
				init = job.Spec.Template.Spec.InitContainers
			case "cronjob":
				job, err := kube.BatchV1().CronJobs("qa").Get(ctx, request.Name, metav1.GetOptions{})
				if err != nil {
					t.Fatal(err)
				}
				mounts = job.Spec.JobTemplate.Spec.Template.Spec.Containers[0].VolumeMounts
				init = job.Spec.JobTemplate.Spec.Template.Spec.InitContainers
			case "testrun":
				run, err := dynamic.Resource(k8s.GetK6TestRunGVR()).Namespace("qa").Get(ctx, request.Name, metav1.GetOptions{})
				if err != nil {
					t.Fatal(err)
				}
				values, _, err := unstructured.NestedSlice(run.Object, "spec", "runner", "volumeMounts")
				if err != nil {
					t.Fatal(err)
				}
				encoded, err := json.Marshal(values)
				if err != nil {
					t.Fatal(err)
				}
				if err := json.Unmarshal(encoded, &mounts); err != nil {
					t.Fatal(err)
				}
				values, _, err = unstructured.NestedSlice(run.Object, "spec", "runner", "initContainers")
				if err != nil {
					t.Fatal(err)
				}
				for _, entry := range values {
					if _, exists := entry.(map[string]interface{})["securityContext"]; exists {
						t.Fatal("TestRun used a field unsupported by the operator initContainer schema")
					}
				}
				encoded, err = json.Marshal(values)
				if err != nil {
					t.Fatal(err)
				}
				if err := json.Unmarshal(encoded, &init); err != nil {
					t.Fatal(err)
				}
			}
			if len(init) != 1 || !slices.Contains(init[0].Args, "--version-id=fixture-v1") {
				t.Fatalf("runtime S3 download was not pinned: %#v", init)
			}
			want := map[string]bool{"/payloads/config.json": false, "/payloads/orders.csv": false, "/payloads/fixtures.json": false, "/datasets/orders.csv": false}
			for _, mount := range mounts {
				if _, ok := want[mount.MountPath]; ok {
					want[mount.MountPath] = mount.ReadOnly || mount.MountPath == "/datasets/orders.csv"
				}
			}
			for path, found := range want {
				if !found {
					t.Errorf("missing mount %s in %v", path, mounts)
				}
			}
			for _, cm := range maps.Items {
				if string(cm.BinaryData["orders.csv"]) == "sku,qty\nABC,1" && string(cm.BinaryData["config.json"]) == "{}" {
					return
				}
			}
			t.Fatal("local payload contents were not persisted")
		})
	}
}
