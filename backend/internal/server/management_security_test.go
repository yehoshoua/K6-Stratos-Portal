package server

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"k6-bedrock-dashboard/backend/internal/database"
	"k6-bedrock-dashboard/backend/internal/k8s"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	kubefake "k8s.io/client-go/kubernetes/fake"
	clienttesting "k8s.io/client-go/testing"
)

func TestScopedJobLaunchLogsAndStop(t *testing.T) {
	s, mux := securityServer(t)
	ctx := context.Background()
	foreignJob := &batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: "other", Namespace: "qa", UID: "other-uid", Labels: map[string]string{"k6s": "enabled"}}}
	foreignPod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "other-pod", Namespace: "qa", OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(foreignJob, batchv1.SchemeGroupVersion.WithKind("Job"))}}}
	foreignMap := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "other-config", Namespace: "qa"}, Data: map[string]string{"script.js": "fixture"}}
	kube := kubefake.NewClientset(foreignJob, foreignPod, foreignMap)
	kube.PrependReactor("create", "jobs", stampHistoryFixture)
	s.clientCache["allowed"] = &k8s.EKSClusterClient{Clientset: kube}
	editor, viewer := sessionFor(t, s, "editor"), sessionFor(t, s, "viewer")
	const target = "/api/k8s/clusters/allowed"
	const launch = `{"name":"scoped","resource_kind":"job","scriptContent":"export default function () {}","spec":{"runner":{"env":[{"name":"SAMPLE","value":"per-run-value"}]}}}`

	w := securityRequest(mux, http.MethodPost, target+"/crds?namespace=qa", editor, launch)
	if w.Code != 200 || strings.Contains(w.Body.String(), "per-run-value") {
		t.Fatalf("launch failed or returned a literal environment value: %d %s", w.Code, w.Body.String())
	}
	jobs := kube.BatchV1().Jobs("qa")
	job, err := jobs.Get(ctx, "scoped", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	podSpec := job.Spec.Template.Spec
	if !managedResource(job) || podSpec.ServiceAccountName != defaultRunnerAccount || podSpec.AutomountServiceAccountToken == nil ||
		*podSpec.AutomountServiceAccountToken || podSpec.Containers[0].Image != defaultRunnerImage ||
		podSpec.SecurityContext == nil || podSpec.Containers[0].Env[0].Value != "per-run-value" {
		t.Fatal("launch did not preserve the test while applying the runner policy")
	}
	assertExecutionHistoryStatus(t, s, executionID("allowed", job, "Job"), "pending")
	for _, item := range []struct {
		name string
		uid  types.UID
	}{
		{"runner-pod", job.UID},
		{"stale-runner-pod", "stale-job-uid"},
	} {
		ref := metav1.NewControllerRef(job, batchv1.SchemeGroupVersion.WithKind("Job"))
		ref.UID = item.uid
		pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: item.name, Namespace: "qa", OwnerReferences: []metav1.OwnerReference{*ref}}}
		if _, err := kube.CoreV1().Pods("qa").Create(ctx, pod, metav1.CreateOptions{}); err != nil {
			t.Fatal(err)
		}
	}

	for _, check := range []struct {
		method, route, token string
		status               int
	}{
		{"GET", "/pods/runner-pod/logs?namespace=qa&follow=true", viewer, 200},
		{"GET", "/pods/stale-runner-pod/logs?namespace=qa", viewer, 404},
		{"GET", "/pods/other-pod/logs?namespace=qa", viewer, 404},
		{"GET", "/pods/runner-pod/logs?namespace=all", viewer, 403},
		{"GET", "/configmaps/other-config?namespace=qa", viewer, 404},
		{"DELETE", "/configmaps/other-config?namespace=qa", editor, 404},
		{"DELETE", "/crds/other?namespace=qa&kind=Job", editor, 404},
		{"DELETE", "/crds/scoped?namespace=qa&kind=Job", viewer, 403},
		{"DELETE", "/crds/scoped?namespace=qa&kind=Job", editor, 200},
	} {
		w := securityRequest(mux, check.method, target+check.route, check.token, "")
		if w.Code != check.status || (strings.HasPrefix(check.route, "/pods/runner-pod/logs?namespace=qa") && w.Body.String() != "fake logs") {
			t.Errorf("%s %s = %d %q, want %d", check.method, check.route, w.Code, w.Body.String(), check.status)
		}
	}
	if _, err := jobs.Get(ctx, "scoped", metav1.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatal("stop did not delete the scoped Job")
	}
	assertExecutionHistoryStatus(t, s, executionID("allowed", job, "Job"), "stopped")
	if _, err := jobs.Get(ctx, "other", metav1.GetOptions{}); err != nil {
		t.Fatal("unmanaged Job was deleted")
	}
}

func TestRunnerPolicyRejectsUnapprovedLaunchOptions(t *testing.T) {
	s, mux := securityServer(t)
	token := sessionFor(t, s, "editor")
	for _, runner := range []string{
		`{"image":"registry.example.test/k6:stable"}`,
		`{"serviceAccountName":"different-runner"}`,
		`{"nodeSelector":{"workload":"special"}}`,
		`{"env":[{"name":"EXAMPLE","valueFrom":{"secretKeyRef":{"name":"unapproved","key":"example"}}}]}`,
	} {
		workload := `{"name":"demo","resource_kind":"job","scriptContent":"export default function () {}","spec":{"runner":` + runner + `}}`
		w := securityRequest(mux, "POST", "/api/k8s/clusters/allowed/crds?namespace=qa", token, workload)
		if w.Code != 400 {
			t.Errorf("unapproved runner accepted: %d %s", w.Code, w.Body.String())
		}
	}
}

func TestRunDefaultsAreRestrictedAndLegacyLiteralsAreEncrypted(t *testing.T) {
	s, mux := securityServer(t)
	s.config.EncryptionKey = make([]byte, 32)
	for k, v := range map[string]string{
		"run_default_env_vars":    `[{"key":"EXAMPLE","value":"legacy-sensitive-value"}]`,
		"run_default_output_args": "--out influxdb=https://metrics.example.test/k6",
		"run_default_use_output":  "true",
	} {
		if err := s.db.UpsertSetting(k, v); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.MigrateRunDefaults(); err != nil {
		t.Fatal(err)
	}
	if err := s.MigrateRunDefaults(); err != nil {
		t.Fatalf("defaults migration cannot be repeated: %v", err)
	}
	legacy, err := s.db.GetSetting("run_default_env_vars")
	if err != nil || legacy != "" {
		t.Fatalf("legacy values were not removed: %v", err)
	}
	archive, err := s.db.GetSetting("run_defaults_legacy_encrypted")
	if err != nil || archive == "" || strings.Contains(archive, "legacy-sensitive-value") {
		t.Fatal("legacy values were not protected")
	}
	raw, err := s.config.Decrypt(archive)
	if err != nil || !strings.Contains(string(raw), "legacy-sensitive-value") {
		t.Fatal("legacy archive could not be recovered")
	}
	if err := s.db.SaveUser(&database.User{Username: "admin", Role: "administrator"}); err != nil {
		t.Fatal(err)
	}
	editor, admin := sessionFor(t, s, "editor"), sessionFor(t, s, "admin")
	const route = "/api/settings/defaults"
	if w := securityRequest(mux, "GET", route, editor, ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"use_output":"true"`) ||
		strings.Contains(w.Body.String(), "metrics.example.test") || strings.Contains(w.Body.String(), "legacy-sensitive-value") {
		t.Fatalf("unprivileged response: %d %s", w.Code, w.Body.String())
	}
	if w := securityRequest(mux, "POST", route, editor, `{}`); w.Code != 403 {
		t.Fatalf("editor changed global defaults: %d", w.Code)
	}
	if w := securityRequest(mux, "POST", route, admin, `{"env_vars":[{"key":"EXAMPLE","value":"new-literal"}]}`); w.Code != 400 {
		t.Fatalf("global literal accepted: %d", w.Code)
	}
	if w := securityRequest(mux, "POST", route, admin, `{"output_args":"--out influxdb=https://metrics.example.test/k6","use_output":"true"}`); w.Code != 200 {
		t.Fatalf("approved non-secret output rejected: %d %s", w.Code, w.Body.String())
	}
}

func TestScopedTestRunLaunchLogsAndStop(t *testing.T) {
	s, mux := securityServer(t)
	kube := kubefake.NewClientset()
	dynamic := dynamicfake.NewSimpleDynamicClient(runtime.NewScheme())
	dynamic.PrependReactor("create", "testruns", stampHistoryFixture)
	s.clientCache["allowed"] = &k8s.EKSClusterClient{Clientset: kube, DynamicClient: dynamic}
	editor, viewer := sessionFor(t, s, "editor"), sessionFor(t, s, "viewer")
	const target = "/api/k8s/clusters/allowed"
	launch := `{"name":"distributed","resource_kind":"testrun","scriptContent":"export default function () {}","spec":{"parallelism":2}}`
	w := securityRequest(mux, "POST", target+"/crds?namespace=qa", editor, launch)
	if w.Code != 200 {
		t.Fatalf("distributed launch: %d %s", w.Code, w.Body.String())
	}
	ctx := context.Background()
	runs := dynamic.Resource(k8s.GetK6TestRunGVR()).Namespace("qa")
	run, err := runs.Get(ctx, "distributed", metav1.GetOptions{})
	if err != nil || !managedResource(run) {
		t.Fatalf("distributed run not owned: %v", err)
	}
	assertExecutionHistoryStatus(t, s, executionID("allowed", run, "TestRun"), "pending")
	env, _, err := unstructured.NestedSlice(run.Object, "spec", "runner", "env")
	if err != nil || len(env) == 0 || env[0].(map[string]any)["value"] != "distributed" {
		t.Fatalf("missing run-specific metric ID: %v", err)
	}
	worker := &batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: "distributed-1", UID: "worker-uid",
		OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(run, k8s.GetK6TestRunGVR().GroupVersion().WithKind("TestRun"))}}}
	if _, err := kube.BatchV1().Jobs("qa").Create(ctx, worker, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "distributed-1-pod",
		OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(worker, batchv1.SchemeGroupVersion.WithKind("Job"))}}}
	if _, err := kube.CoreV1().Pods("qa").Create(ctx, pod, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	w = securityRequest(mux, "GET", target+"/pods/distributed-1-pod/logs?namespace=qa", viewer, "")
	if w.Code != 200 || w.Body.String() != "fake logs" {
		t.Fatalf("distributed logs: %d %s", w.Code, w.Body.String())
	}
	w = securityRequest(mux, "DELETE", target+"/crds/distributed?namespace=qa&kind=TestRun", editor, "")
	if w.Code != 200 {
		t.Fatalf("distributed stop: %d %s", w.Code, w.Body.String())
	}
	if _, err := runs.Get(ctx, "distributed", metav1.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatal("stop did not remove the TestRun")
	}
	assertExecutionHistoryStatus(t, s, executionID("allowed", run, "TestRun"), "stopped")
}

func TestScopedCronJobActionsPreserveStoredSettings(t *testing.T) {
	s, mux := securityServer(t)
	kube := kubefake.NewClientset()
	s.clientCache["allowed"] = &k8s.EKSClusterClient{Clientset: kube}
	token := sessionFor(t, s, "editor")
	const target = "/api/k8s/clusters/allowed"
	const launch = `{"name":"daily","resource_kind":"cronjob","cronExpression":"0 9 * * *","scriptContent":"export default function () {}","spec":{"runner":{"env":[{"name":"EXAMPLE","value":"per-run-fixture"}]}}}`
	for _, req := range []struct{ method, endpoint, body string }{
		{"POST", "/crds?namespace=qa", launch},
		{"PATCH", "/batch-workloads/cronjobs/daily?namespace=qa", `{"cronExpression":"0 10 * * *"}`},
		{"POST", "/batch-workloads/cronjobs/daily/toggle?namespace=qa", ""},
		{"POST", "/batch-workloads/cronjobs/daily/toggle?namespace=qa", ""},
		{"POST", "/crds/daily/relaunch?namespace=qa&kind=CronJob", ""},
	} {
		w := securityRequest(mux, req.method, target+req.endpoint, token, req.body)
		if w.Code != 200 || strings.Contains(w.Body.String(), "per-run-fixture") {
			t.Fatalf("%s %s: %d %s", req.method, req.endpoint, w.Code, w.Body.String())
		}
	}
	ctx := context.Background()
	cron, err := kube.BatchV1().CronJobs("qa").Get(ctx, "daily", metav1.GetOptions{})
	if err != nil || cron.Spec.Schedule != "0 10 * * *" || cron.Spec.Suspend == nil || *cron.Spec.Suspend {
		t.Fatalf("stored CronJob did not retain expected schedule: %v", err)
	}
	jobs, err := kube.BatchV1().Jobs("qa").List(ctx, metav1.ListOptions{})
	if err != nil || len(jobs.Items) != 1 || jobs.Items[0].Spec.Template.Spec.Containers[0].Env[0].Value != "per-run-fixture" {
		t.Fatal("manual run did not retain the server-side environment")
	}
}

func stampHistoryFixture(action clienttesting.Action) (bool, runtime.Object, error) {
	object := action.(clienttesting.CreateAction).GetObject().(metav1.Object)
	object.SetUID(types.UID(object.GetName() + "-uid"))
	object.SetCreationTimestamp(metav1.NewTime(time.Now()))
	return false, nil, nil
}

func assertExecutionHistoryStatus(t *testing.T, s *Server, id, status string) {
	t.Helper()
	execution, err := s.db.GetExecution(context.Background(), id)
	if err != nil || execution == nil || execution.Status != status {
		t.Fatalf("want stored execution %q in status %s, got %+v (%v)", id, status, execution, err)
	}
}
