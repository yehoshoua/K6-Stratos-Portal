package server

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"golang.org/x/sync/errgroup"
	"k6-bedrock-dashboard/backend/internal/database"
	"k6-bedrock-dashboard/backend/internal/influx"
	"k6-bedrock-dashboard/backend/internal/k8s"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

const historyPageSize = 50
const metricSettleTime = 20 * time.Second

func executionID(clusterID string, object metav1.Object, kind string) string {
	if object.GetUID() == "" {
		return ""
	}
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte(strings.Join([]string{
		clusterID, object.GetNamespace(), kind, string(object.GetUID()),
	}, "\x00"))).String()
}

func executionRecord(target database.ExecutionTarget, object metav1.Object, kind string, observed time.Time) database.Execution {
	created := object.GetCreationTimestamp()
	return database.Execution{
		ID: executionID(target.ClusterID, object, kind), WorkspaceID: target.WorkspaceID,
		ClusterID: target.ClusterID, Namespace: object.GetNamespace(), Kind: kind, Name: object.GetName(),
		CreatedMS: created.UnixMilli(), ObservedMS: observed.UnixMilli(), Status: "pending", Trigger: "manual",
	}
}

func jobExecution(target database.ExecutionTarget, job *batchv1.Job, observed time.Time) database.Execution {
	record := executionRecord(target, job, "Job", observed)
	if ref := metav1.GetControllerOf(job); ref != nil && ref.Kind == "CronJob" {
		record.Trigger = "scheduled"
	}
	record.Parallelism = 1
	if job.Spec.Parallelism != nil {
		record.Parallelism = int(*job.Spec.Parallelism)
	}
	if len(job.Spec.Template.Spec.Containers) > 0 {
		record.RunnerImage = job.Spec.Template.Spec.Containers[0].Image
	}
	if job.Status.StartTime != nil {
		record.Status = "running"
	}
	for _, condition := range job.Status.Conditions {
		if condition.Status != corev1.ConditionTrue {
			continue
		}
		switch condition.Type {
		case batchv1.JobComplete:
			record.Status = "succeeded"
		case batchv1.JobFailed:
			record.Status = "failed"
		default:
			continue
		}
		ended := condition.LastTransitionTime.Time
		if job.Status.CompletionTime != nil {
			ended = job.Status.CompletionTime.Time
		}
		if ended.IsZero() {
			ended = observed
		}
		record.FinishedMS = ended.UnixMilli()
		break
	}
	return record
}

// Wizard scripts read STRATOS_RUN_ID if present. Refresh it when cloning
// a TestRun so the new execution does not write under its predecessor's name.
func setTestRunMetricID(spec map[string]any, name string) {
	runner := spec["runner"].(map[string]any)
	env, _ := runner["env"].([]any)
	value := map[string]any{"name": "STRATOS_RUN_ID", "value": name}
	for i, item := range env {
		entry, _ := item.(map[string]any)
		if entry["name"] == "STRATOS_RUN_ID" {
			env[i] = value
			return
		}
	}
	runner["env"] = append(env, value)
}

func testRunExecution(target database.ExecutionTarget, run *unstructured.Unstructured, observed time.Time) database.Execution {
	record := executionRecord(target, run, "TestRun", observed)
	labels := run.GetLabels()
	if labels["k6s-schedule-id"] != "" || labels["k6s-run-source"] != "" {
		record.Trigger = "scheduled"
	}
	record.RunnerImage, _, _ = unstructured.NestedString(run.Object, "spec", "runner", "image")
	parallelism, _, _ := unstructured.NestedInt64(run.Object, "spec", "parallelism")
	record.Parallelism = int(parallelism)
	stage, _, _ := unstructured.NestedString(run.Object, "status", "stage")
	switch strings.ToLower(stage) {
	case "started", "running", "stopping":
		record.Status = "running"
	case "finished", "complete", "completed":
		record.Status = "succeeded"
	case "error", "failed":
		record.Status = "failed"
	}
	if record.Status == "succeeded" || record.Status == "failed" {
		record.FinishedMS = observed.UnixMilli()
	}
	return record
}

func (s *Server) historyTarget(clusterID, namespace string) database.ExecutionTarget {
	target := database.ExecutionTarget{ClusterID: clusterID, Namespace: namespace}
	if cluster := s.storedCluster(clusterID); cluster != nil {
		target.WorkspaceID = workspaceID(cluster.WorkspaceID)
	}
	return target
}

func (s *Server) recordExecution(record database.Execution) {
	if s.db == nil || record.ID == "" || record.WorkspaceID == "" || record.CreatedMS <= 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := s.db.ObserveExecution(ctx, record); err != nil {
		// Kubernetes already accepted the action. Reconciliation can recover the
		// record without asking the caller to repeat a successful launch.
		log.Printf("execution history: failed to save %s %s: %v", record.Kind, record.ID, err)
	}
}

func (s *Server) recordStoppedExecution(record database.Execution) {
	if record.Status == "succeeded" || record.Status == "failed" {
		return
	}
	record.Status = "stopped"
	now := time.Now().UnixMilli()
	record.FinishedMS, record.ObservedMS = now, now
	s.recordExecution(record)
}

func (s *Server) startExecutionHistory(ctx context.Context) func() {
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			s.reconcileExecutionHistory(ctx)
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	return func() { <-done }
}

func (s *Server) reconcileExecutionHistory(ctx context.Context) {
	if s.db == nil {
		return
	}
	clusters, err := s.db.GetClusters()
	if err != nil {
		return
	}
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(4)
	for _, cluster := range clusters {
		namespaces := strings.FieldsFunc(cluster.Namespaces, func(r rune) bool { return r == ',' })
		if len(namespaces) == 0 || cluster.AuthType == "mock" || groupCtx.Err() != nil {
			continue
		}
		group.Go(func() error {
			client, mock, err := s.getClusterClient(cluster.ID)
			if err != nil || mock {
				return nil
			}
			for _, raw := range namespaces {
				ns := strings.TrimSpace(raw)
				if ns == "" || ns == "all" || groupCtx.Err() != nil {
					continue
				}
				target := database.ExecutionTarget{WorkspaceID: workspaceID(cluster.WorkspaceID), ClusterID: cluster.ID, Namespace: ns}
				s.reconcileExecutionTarget(groupCtx, client, target)
			}
			return nil
		})
	}
	_ = group.Wait()

	now := time.Now()
	if !s.metricsConfigured() {
		return
	}
	waiting, err := s.db.ExecutionsAwaitingMetrics(ctx, now.Add(-48*time.Hour).UnixMilli(),
		now.Add(-metricSettleTime).UnixMilli(), now.Add(-5*time.Minute).UnixMilli(), 8)
	if err != nil {
		return
	}
	for i := range waiting {
		if ctx.Err() != nil {
			break
		}
		run := &waiting[i]
		cluster := s.storedCluster(run.ClusterID)
		if cluster == nil || workspaceID(cluster.WorkspaceID) != run.WorkspaceID ||
			!configuredHistoryNamespace(cluster, run.Namespace) {
			_ = s.db.SaveExecutionMetrics(ctx, run.ID, now.UnixMilli(), "", 0)
			continue
		}
		s.influxMu.RLock()
		_, _ = s.historyMetrics(ctx, run, s.influxSvc)
		s.influxMu.RUnlock()
	}
}

func (s *Server) reconcileExecutionTarget(ctx context.Context, client *k8s.EKSClusterClient, target database.ExecutionTarget) {
	observed := time.Now()
	ns := target.Namespace
	if client.Clientset != nil {
		jobs, err := client.Clientset.BatchV1().Jobs(ns).List(ctx, metav1.ListOptions{LabelSelector: managedByLabel + "=" + managedByStratos})
		if err == nil {
			seen := make([]string, 0, len(jobs.Items))
			for i := range jobs.Items {
				job := &jobs.Items[i]
				if ref := metav1.GetControllerOf(job); ref != nil && (ref.Kind == "TestRun" || ref.Kind == "K6") {
					continue
				}
				record := jobExecution(target, job, observed)
				s.recordExecution(record)
				seen = append(seen, record.ID)
			}
			if err := s.db.MarkMissingExecutions(ctx, target, "Job", observed.UnixMilli(), seen); err != nil {
				log.Printf("execution history: reconcile Jobs: %v", err)
			}
		}
	}
	if client.DynamicClient != nil {
		runs, err := client.ListK6CustomResources(ctx, ns)
		if err == nil {
			seen := make([]string, 0, len(runs))
			for i := range runs {
				if managedResource(&runs[i]) {
					record := testRunExecution(target, &runs[i], observed)
					s.recordExecution(record)
					seen = append(seen, record.ID)
				}
			}
			if err := s.db.MarkMissingExecutions(ctx, target, "TestRun", observed.UnixMilli(), seen); err != nil {
				log.Printf("execution history: reconcile TestRuns: %v", err)
			}
		}
	}
}

func (s *Server) handleExecutionHistory(w http.ResponseWriter, r *http.Request) {
	before := r.URL.Query().Get("before")
	var beforeMS int64
	var beforeID string
	if before != "" {
		stamp, id, ok := strings.Cut(before, ":")
		beforeMS, _ = strconv.ParseInt(stamp, 10, 64)
		if _, err := uuid.Parse(id); !ok || err != nil || beforeMS <= 0 {
			s.writeError(w, 400, "invalid history cursor")
			return
		}
		beforeID = id
	}
	clusters, err := s.db.GetClusters()
	if err != nil {
		s.writeError(w, 500, "could not load execution history")
		return
	}
	targets := []database.ExecutionTarget{}
	selectedCluster := r.URL.Query().Get("cluster_id")
	selectedNamespace := r.URL.Query().Get("namespace")
	for _, cluster := range clusters {
		if selectedCluster != "" && selectedCluster != cluster.ID {
			continue
		}
		current, namespaces, err := s.clusterAccess(r, cluster.ID, false)
		if err != nil {
			continue
		}
		for _, ns := range namespaces {
			if ns != "all" && (selectedNamespace == "" || selectedNamespace == ns) {
				targets = append(targets, database.ExecutionTarget{WorkspaceID: workspaceID(current.WorkspaceID), ClusterID: cluster.ID, Namespace: ns})
			}
		}
	}
	runs, err := s.db.ListExecutionHistory(r.Context(), targets, beforeMS, beforeID, historyPageSize+1)
	if err != nil {
		s.writeError(w, 500, "could not load execution history")
		return
	}
	next := ""
	if len(runs) > historyPageSize {
		runs = runs[:historyPageSize]
		last := runs[len(runs)-1]
		next = strconv.FormatInt(last.CreatedMS, 10) + ":" + last.ID
	}
	writeJSON(w, map[string]any{"runs": runs, "next": next})
}

func (s *Server) historyRunAllowed(r *http.Request, execution *database.Execution) bool {
	if execution == nil || !s.workspaceAccess(r, execution.WorkspaceID, false) {
		return false
	}
	cluster, namespaces, err := s.clusterAccess(r, execution.ClusterID, false)
	return err == nil && workspaceID(cluster.WorkspaceID) == execution.WorkspaceID &&
		execution.Namespace != "all" && containsString(namespaces, execution.Namespace)
}

func configuredHistoryNamespace(cluster *database.ClusterConfig, namespace string) bool {
	for _, ns := range strings.Split(cluster.Namespaces, ",") {
		if namespace != "all" && strings.TrimSpace(ns) == namespace {
			return true
		}
	}
	return false
}

func (s *Server) historyMetrics(ctx context.Context, execution *database.Execution, metrics *influx.MetricsService) (influx.ExecutionMetrics, error) {
	var cached influx.ExecutionMetrics
	if execution.MetricsJSON != "" {
		if err := json.Unmarshal([]byte(execution.MetricsJSON), &cached); err != nil {
			return cached, err
		}
	}
	now := time.Now()
	end := time.UnixMilli(execution.FinishedMS)
	if cached.Count() == 3 || execution.FinishedMS <= execution.CreatedMS ||
		(execution.Status != "succeeded" && execution.Status != "failed") ||
		now.Sub(end) < metricSettleTime || !metrics.Configured() {
		return cached, nil
	}
	query, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	result, err := metrics.QueryExecutionMetrics(query, execution.Name, execution.ClusterID, execution.Namespace,
		time.UnixMilli(execution.CreatedMS), end.Add(time.Millisecond))
	var snapshot string
	count := result.Count()
	if count > 0 {
		encoded, err := json.Marshal(result)
		if err != nil {
			return cached, err
		}
		snapshot = string(encoded)
	}
	// Keep partial snapshots so that retention in InfluxDB does not remove
	// the signals already collected. Reconciliation retries incomplete runs.
	if saveErr := s.db.SaveExecutionMetrics(ctx, execution.ID, now.UnixMilli(), snapshot, count); saveErr != nil {
		log.Printf("execution history: could not cache summary for %s: %v", execution.ID, saveErr)
	}
	if count < cached.Count() {
		return cached, err
	}
	return result, err
}
