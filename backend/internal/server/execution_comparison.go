package server

import (
	"math"
	"net/http"
	"sync"

	"github.com/google/uuid"
	"k6-bedrock-dashboard/backend/internal/database"
	"k6-bedrock-dashboard/backend/internal/influx"
)

type executionSignal struct {
	Metric    string   `json:"metric"`
	Unit      string   `json:"unit"`
	Baseline  *float64 `json:"baseline"`
	Candidate *float64 `json:"candidate"`
	Delta     *float64 `json:"delta"`
	Tolerance float64  `json:"tolerance"`
	Verdict   string   `json:"verdict"`
}

type executionComparison struct {
	Verdict string            `json:"verdict"`
	Reason  string            `json:"reason,omitempty"`
	Signals []executionSignal `json:"signals"`
}

func compareExecutionMetrics(baseline, candidate *database.Execution, b, c influx.ExecutionMetrics) executionComparison {
	result := executionComparison{Verdict: "pass", Signals: []executionSignal{
		{Metric: "p95", Unit: "percent", Baseline: b.P95MS, Candidate: c.P95MS, Tolerance: 15},
		{Metric: "error_rate", Unit: "percentage_points", Baseline: b.ErrorRate, Candidate: c.ErrorRate, Tolerance: 1},
		{Metric: "throughput", Unit: "percent", Baseline: b.ThroughputRPS, Candidate: c.ThroughputRPS, Tolerance: 10},
	}}
	missing, regression := false, false
	for i := range result.Signals {
		signal := &result.Signals[i]
		signal.Verdict = "missing"
		if !finiteComparisonValue(signal.Baseline) || !finiteComparisonValue(signal.Candidate) {
			missing = true
			continue
		}
		base, trial := *signal.Baseline, *signal.Candidate
		var delta float64
		if signal.Unit == "percentage_points" {
			delta = (trial - base) * 100
		} else if base > 0 {
			delta = (trial/base - 1) * 100
		} else {
			missing = true
			continue
		}
		signal.Delta = &delta
		signal.Verdict = "pass"
		if (signal.Metric == "throughput" && delta < -signal.Tolerance-1e-9) ||
			(signal.Metric != "throughput" && delta > signal.Tolerance+1e-9) {
			signal.Verdict = "regression"
			regression = true
		}
	}
	switch {
	case !comparableExecutionShape(baseline, candidate):
		result.Verdict, result.Reason = "inconclusive", "configuration"
		for i := range result.Signals {
			if result.Signals[i].Verdict != "missing" {
				result.Signals[i].Verdict = "inconclusive"
			}
		}
	case regression:
		result.Verdict = "regression"
	case missing:
		result.Verdict, result.Reason = "inconclusive", "metrics"
	case candidate.Status == "failed":
		result.Verdict, result.Reason = "inconclusive", "candidate_failed"
	}
	return result
}

func comparableExecutionShape(baseline, candidate *database.Execution) bool {
	if baseline.Kind != candidate.Kind || baseline.Parallelism <= 0 || baseline.Parallelism != candidate.Parallelism ||
		baseline.RunnerImage == "" || baseline.RunnerImage != candidate.RunnerImage {
		return false
	}
	// A failed candidate can still provide evidence of a regression. A failed
	// reference is not the performance baseline for a later pass.
	return baseline.Status == "succeeded" && (candidate.Status == "succeeded" || candidate.Status == "failed")
}

func (s *Server) handleCompareExecutions(w http.ResponseWriter, r *http.Request) {
	candidateID, baselineID := r.PathValue("id"), r.URL.Query().Get("baseline")
	_, candidateErr := uuid.Parse(candidateID)
	_, baselineErr := uuid.Parse(baselineID)
	if candidateErr != nil || baselineErr != nil || candidateID == baselineID {
		s.writeError(w, 400, "select two different executions")
		return
	}
	candidate, err := s.db.GetExecution(r.Context(), candidateID)
	if err != nil {
		s.writeError(w, 500, "could not load execution")
		return
	}
	baseline, err := s.db.GetExecution(r.Context(), baselineID)
	if err != nil {
		s.writeError(w, 500, "could not load execution")
		return
	}
	if !s.historyRunAllowed(r, candidate) || !s.historyRunAllowed(r, baseline) {
		s.writeError(w, 404, "execution not found")
		return
	}
	if baseline.ClusterID != candidate.ClusterID || baseline.Namespace != candidate.Namespace || baseline.WorkspaceID != candidate.WorkspaceID {
		s.writeError(w, 400, "comparisons require the same cluster and namespace")
		return
	}
	var b, c influx.ExecutionMetrics
	s.influxMu.RLock()
	var queries sync.WaitGroup
	queries.Go(func() { b, baselineErr = s.historyMetrics(r.Context(), baseline, s.influxSvc) })
	queries.Go(func() { c, candidateErr = s.historyMetrics(r.Context(), candidate, s.influxSvc) })
	queries.Wait()
	s.influxMu.RUnlock()
	comparison := compareExecutionMetrics(baseline, candidate, b, c)
	if (baselineErr != nil || candidateErr != nil) && comparison.Reason == "metrics" {
		comparison.Reason = "query"
	}
	writeJSON(w, comparison)
}

// Finiteness is also checked on database snapshots before using them across runs.
func finiteComparisonValue(n *float64) bool {
	return n != nil && !math.IsInf(*n, 0) && !math.IsNaN(*n)
}
