package database

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

type Execution struct {
	ID          string `json:"id"`
	WorkspaceID string `json:"-"`
	ClusterID   string `json:"cluster_id"`
	Namespace   string `json:"namespace"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	Status      string `json:"status"`
	Trigger     string `json:"trigger"`
	Parallelism int    `json:"parallelism"`
	RunnerImage string `json:"runner_image"`
	CreatedMS   int64  `json:"created_ms"`
	FinishedMS  int64  `json:"finished_ms,omitempty"`
	ObservedMS  int64  `json:"-"`
	MetricsJSON string `json:"-"`
	MetricCount int    `json:"-"`
}

type ExecutionTarget struct {
	WorkspaceID, ClusterID, Namespace string
}

const executionColumns = `id, workspace_id, cluster_id, namespace, kind, name, status, trigger,
	parallelism, runner_image, created_ms, finished_ms, observed_ms, metrics_json, metric_count`

func (db *DB) createExecutionTables() error {
	_, err := db.conn.Exec(`
	CREATE TABLE IF NOT EXISTS execution_history (
		id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, cluster_id TEXT NOT NULL, namespace TEXT NOT NULL,
		kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, trigger TEXT NOT NULL,
		parallelism INTEGER NOT NULL, runner_image TEXT NOT NULL,
		created_ms BIGINT NOT NULL, finished_ms BIGINT NOT NULL, observed_ms BIGINT NOT NULL,
		metrics_json TEXT NOT NULL DEFAULT '', metric_count INTEGER NOT NULL DEFAULT 0,
		metrics_checked_ms BIGINT NOT NULL DEFAULT 0
	);
	CREATE INDEX IF NOT EXISTS execution_history_target_date
	ON execution_history (workspace_id, cluster_id, namespace, created_ms DESC, id DESC);
	CREATE INDEX IF NOT EXISTS execution_history_metrics_queue
	ON execution_history (status, finished_ms, metrics_checked_ms);
	`)
	return err
}

func (db *DB) ObserveExecution(ctx context.Context, execution Execution) error {
	// A stale poll cannot undo an explicit stop or a newer observation.
	_, err := db.conn.ExecContext(ctx, db.rebind(`
		INSERT INTO execution_history (`+executionColumns+`)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT (id) DO UPDATE SET status=excluded.status, finished_ms=excluded.finished_ms,
			observed_ms=excluded.observed_ms
		WHERE excluded.observed_ms >= execution_history.observed_ms
		  AND execution_history.status IN ('pending','running','unknown','removed')
	`), execution.ID, execution.WorkspaceID, execution.ClusterID, execution.Namespace, execution.Kind,
		execution.Name, execution.Status, execution.Trigger, execution.Parallelism, execution.RunnerImage,
		execution.CreatedMS, execution.FinishedMS, execution.ObservedMS, "", 0)
	return err
}

func (db *DB) MarkMissingExecutions(ctx context.Context, target ExecutionTarget, kind string, observedMS int64, seen []string) error {
	query := `UPDATE execution_history SET status='removed', finished_ms=?, observed_ms=?
	WHERE workspace_id=? AND cluster_id=? AND namespace=? AND kind=?
	AND status IN ('pending','running','unknown') AND observed_ms<? AND created_ms<?`
	args := []any{observedMS, observedMS, target.WorkspaceID, target.ClusterID, target.Namespace, kind, observedMS, observedMS}
	if len(seen) != 0 {
		query += " AND id NOT IN (" + strings.TrimSuffix(strings.Repeat("?,", len(seen)), ",") + ")"
		for _, id := range seen {
			args = append(args, id)
		}
	}
	_, err := db.conn.ExecContext(ctx, db.rebind(query), args...)
	return err
}

func scanExecution(scanner interface{ Scan(...any) error }) (Execution, error) {
	var e Execution
	err := scanner.Scan(&e.ID, &e.WorkspaceID, &e.ClusterID, &e.Namespace, &e.Kind, &e.Name,
		&e.Status, &e.Trigger, &e.Parallelism, &e.RunnerImage, &e.CreatedMS, &e.FinishedMS,
		&e.ObservedMS, &e.MetricsJSON, &e.MetricCount)
	return e, err
}

func (db *DB) GetExecution(ctx context.Context, id string) (*Execution, error) {
	e, err := scanExecution(db.conn.QueryRowContext(ctx,
		db.rebind("SELECT "+executionColumns+" FROM execution_history WHERE id=?"), id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &e, err
}

func (db *DB) executionRows(ctx context.Context, query string, args ...any) ([]Execution, error) {
	rows, err := db.conn.QueryContext(ctx, db.rebind(query), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []Execution{}
	for rows.Next() {
		execution, err := scanExecution(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, execution)
	}
	return result, rows.Err()
}

func (db *DB) ListExecutionHistory(ctx context.Context, targets []ExecutionTarget, beforeMS int64, beforeID string, limit int) ([]Execution, error) {
	if len(targets) == 0 {
		return []Execution{}, nil
	}
	// Group namespaces by cluster to keep the SQL expression depth bounded.
	type clusterScope struct{ workspace, cluster string }
	namespaces := make(map[clusterScope][]string)
	for _, target := range targets {
		key := clusterScope{target.WorkspaceID, target.ClusterID}
		namespaces[key] = append(namespaces[key], target.Namespace)
	}
	clauses := make([]string, 0, len(namespaces))
	args := make([]any, 0, len(targets)+2*len(namespaces)+4)
	for key, values := range namespaces {
		clauses = append(clauses, "(workspace_id=? AND cluster_id=? AND namespace IN ("+
			strings.TrimSuffix(strings.Repeat("?,", len(values)), ",")+"))")
		args = append(args, key.workspace, key.cluster)
		for _, ns := range values {
			args = append(args, ns)
		}
	}
	query := "SELECT " + executionColumns + " FROM execution_history WHERE (" + strings.Join(clauses, " OR ") + ")"
	if beforeID != "" {
		query += " AND (created_ms < ? OR (created_ms = ? AND id < ?))"
		args = append(args, beforeMS, beforeMS, beforeID)
	}
	return db.executionRows(ctx, query+" ORDER BY created_ms DESC, id DESC LIMIT ?", append(args, limit)...)
}

func (db *DB) ExecutionsAwaitingMetrics(ctx context.Context, sinceMS, settledMS, retryBeforeMS int64, limit int) ([]Execution, error) {
	return db.executionRows(ctx, "SELECT "+executionColumns+` FROM execution_history
		WHERE status IN ('succeeded','failed') AND finished_ms BETWEEN ? AND ?
		AND metric_count < 3 AND metrics_checked_ms <= ?
		ORDER BY metrics_checked_ms, finished_ms DESC LIMIT ?`, sinceMS, settledMS, retryBeforeMS, limit)
}

func (db *DB) SaveExecutionMetrics(ctx context.Context, id string, checkedMS int64, snapshot string, count int) error {
	_, err := db.conn.ExecContext(ctx, db.rebind(`UPDATE execution_history
		SET metrics_json=CASE WHEN ? > 0 AND ? >= metric_count THEN ? ELSE metrics_json END,
			metric_count=CASE WHEN ? > metric_count THEN ? ELSE metric_count END,
			metrics_checked_ms=?
		WHERE id=? AND metric_count < 3 AND metrics_checked_ms <= ?`),
		count, count, snapshot, count, count, checkedMS, id, checkedMS)
	return err
}
