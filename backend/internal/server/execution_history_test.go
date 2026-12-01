package server

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"k6-bedrock-dashboard/backend/internal/database"
	"k6-bedrock-dashboard/backend/internal/influx"
)

func TestExecutionHistoryComparisonAndScope(t *testing.T) {
	s, mux := securityServer(t)
	ctx := context.Background()
	files := []struct {
		name, workspace, cluster, namespace, status, metrics string
		count                                                int
	}{
		{"baseline", "default", "allowed", "qa", "succeeded", `{"p95_ms":200,"error_rate":0.01,"throughput_rps":100}`, 3},
		{"current", "default", "allowed", "qa", "succeeded", `{"p95_ms":240,"error_rate":0.018,"throughput_rps":80}`, 3},
		{"partial", "default", "allowed", "qa", "succeeded", `{"p95_ms":190,"error_rate":0.01}`, 2},
		{"failed", "default", "allowed", "qa", "failed", `{"p95_ms":190,"error_rate":0.01,"throughput_rps":100}`, 3},
		{"staging-private", "default", "allowed", "staging", "succeeded", `{}`, 0},
		{"workspace-private", "other", "hidden", "qa", "succeeded", `{}`, 0},
	}
	now := time.Now()
	ids := map[string]string{}
	for i, file := range files {
		id := uuid.NewString()
		ids[file.name] = id
		created := now.Add(-time.Duration(i+2) * time.Minute)
		execution := database.Execution{
			ID: id, WorkspaceID: file.workspace, ClusterID: file.cluster, Namespace: file.namespace,
			Kind: "TestRun", Name: file.name, Status: file.status, Trigger: "manual",
			Parallelism: 2, RunnerImage: "runner@sha256:example",
			CreatedMS: created.UnixMilli(), FinishedMS: created.Add(30 * time.Second).UnixMilli(), ObservedMS: now.UnixMilli(),
		}
		if err := s.db.ObserveExecution(ctx, execution); err != nil {
			t.Fatal(err)
		}
		if err := s.db.SaveExecutionMetrics(ctx, id, now.UnixMilli(), file.metrics, file.count); err != nil {
			t.Fatal(err)
		}
	}
	viewer := sessionFor(t, s, "viewer")
	if err := s.db.SaveUserScope(&database.UserScope{Username: "viewer", ClusterID: "allowed", Namespace: "qa"}); err != nil {
		t.Fatal(err)
	}
	w := securityRequest(mux, http.MethodGet, "/api/v1/executions", viewer, "")
	var page struct{ Runs []database.Execution }
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != 200 || len(page.Runs) != 4 || page.Runs[0].Name != "baseline" {
		t.Fatalf("wrong history: %d %s (%v)", w.Code, w.Body.String(), err)
	}
	if strings.Contains(w.Body.String(), "p95_ms") {
		t.Fatal("metric storage leaked into the history list")
	}

	for _, check := range []struct {
		run, baseline, user, verdict, reason string
		status                               int
	}{
		{"current", "baseline", viewer, "regression", "", 200},
		{"partial", "baseline", viewer, "inconclusive", "metrics", 200},
		{"failed", "baseline", viewer, "inconclusive", "candidate_failed", 200},
		{"current", "staging-private", viewer, "", "", 404},
		{"current", "workspace-private", viewer, "", "", 404},
		{"current", "baseline", sessionFor(t, s, "outsider"), "", "", 404},
	} {
		t.Run(check.run+"/"+check.baseline+"/"+check.verdict+check.reason, func(t *testing.T) {
			path := "/api/v1/executions/" + ids[check.run] + "/compare?baseline=" + ids[check.baseline]
			w := securityRequest(mux, http.MethodGet, path, check.user, "")
			if w.Code != check.status {
				t.Fatalf("status %d: %s", w.Code, w.Body.String())
			}
			if check.status != 200 {
				return
			}
			var result executionComparison
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil ||
				result.Verdict != check.verdict || result.Reason != check.reason || len(result.Signals) != 3 {
				t.Fatalf("incorrect comparison: %s (%v)", w.Body.String(), err)
			}
			if check.run == "current" &&
				(result.Signals[0].Verdict != "regression" || result.Signals[1].Verdict != "pass" || result.Signals[2].Verdict != "regression") {
				t.Fatalf("incorrect metric verdicts: %s", w.Body.String())
			}
		})
	}
}

func TestExecutionComparisonToleranceBoundaries(t *testing.T) {
	pointer := func(n float64) *float64 { return &n }
	run := database.Execution{Kind: "Job", Status: "succeeded", Parallelism: 1, RunnerImage: "k6"}
	baseline := influx.ExecutionMetrics{P95MS: pointer(200), ErrorRate: pointer(0), ThroughputRPS: pointer(100)}
	candidate := influx.ExecutionMetrics{P95MS: pointer(230), ErrorRate: pointer(0.01), ThroughputRPS: pointer(90)}
	if result := compareExecutionMetrics(&run, &run, baseline, candidate); result.Verdict != "pass" {
		t.Fatalf("exactly on the tolerances: %+v", result)
	}
	other := run
	other.Parallelism = 2
	if result := compareExecutionMetrics(&run, &other, baseline, candidate); result.Verdict != "inconclusive" || result.Reason != "configuration" {
		t.Fatalf("different parallelism: %+v", result)
	}
}
