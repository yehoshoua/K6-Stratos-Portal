package influx

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// ExecutionMetrics represents request-level aggregates for an exact execution
// tag and time range. A missing signal is never represented as zero.
type ExecutionMetrics struct {
	P95MS         *float64 `json:"p95_ms"`
	ErrorRate     *float64 `json:"error_rate"`
	ThroughputRPS *float64 `json:"throughput_rps"`
}

type requestAggregates struct {
	numbers     map[string]float64
	first, last time.Time
}

func (m ExecutionMetrics) Count() int {
	count := 0
	for _, value := range []*float64{m.P95MS, m.ErrorRate, m.ThroughputRPS} {
		if value != nil {
			count++
		}
	}
	return count
}

func (a requestAggregates) metrics() ExecutionMetrics {
	var result ExecutionMetrics
	count := a.numbers["requests"]
	if !finite(count) || count <= 0 {
		return result
	}
	if value, ok := a.numbers["p95"]; ok && finite(value) && value >= 0 && a.numbers["latency_count"] == count {
		result.P95MS = &value
	}
	if value, ok := a.numbers["error_rate"]; ok && finite(value) && value >= 0 && value <= 1 && a.numbers["failure_count"] == count {
		result.ErrorRate = &value
	}
	if span := a.last.Sub(a.first).Seconds(); !a.first.IsZero() && count > 1 && span > 0 {
		rate := count / span
		result.ThroughputRPS = &rate
	}
	return result
}

func finite(value float64) bool { return !math.IsNaN(value) && !math.IsInf(value, 0) }

func (s *MetricsService) QueryExecutionMetrics(ctx context.Context, run, cluster, namespace string, start, end time.Time) (ExecutionMetrics, error) {
	if !s.Configured() {
		return ExecutionMetrics{}, nil
	}
	if run == "" || cluster == "" || namespace == "" {
		return ExecutionMetrics{}, fmt.Errorf("execution, cluster and namespace are required")
	}
	from, to := start.UTC().Format(time.RFC3339Nano), end.UTC().Format(time.RFC3339Nano)
	if err := validateMetricQuery(run, "http_reqs", "", from, to, cluster, namespace); err != nil {
		return ExecutionMetrics{}, err
	}
	var aggregates requestAggregates
	var err error
	if s.version == "v1" {
		aggregates, err = s.executionMetricsV1(ctx, run, cluster, namespace, from, to)
	} else {
		aggregates, err = s.executionMetricsV2(ctx, run, cluster, namespace, from, to)
	}
	if err != nil {
		return ExecutionMetrics{}, err
	}
	return aggregates.metrics(), nil
}

func (s *MetricsService) executionMetricsV1(ctx context.Context, run, cluster, namespace, from, to string) (requestAggregates, error) {
	out := requestAggregates{numbers: make(map[string]float64)}
	filter := fmt.Sprintf(" WHERE test_run_id = '%s' AND cluster = '%s' AND namespace = '%s' AND time >= '%s' AND time <= '%s'",
		run, cluster, namespace, from, to)
	queries := []string{
		`SELECT PERCENTILE("value",95) AS "p95" FROM "http_req_duration"`,
		`SELECT COUNT("value") AS "latency_count" FROM "http_req_duration"`,
		`SELECT MEAN("value") AS "error_rate", COUNT("value") AS "failure_count" FROM "http_req_failed"`,
		`SELECT SUM("value") AS "requests" FROM "http_reqs"`,
		`SELECT FIRST("value") AS "first_request" FROM "http_reqs"`,
		`SELECT LAST("value") AS "last_request" FROM "http_reqs"`,
	}
	for i := range queries {
		queries[i] += filter
	}
	u, err := url.Parse(s.url)
	if err != nil {
		return out, err
	}
	u.Path = "/query"
	u.RawQuery = url.Values{"db": {s.bucket}, "q": {strings.Join(queries, ";")}}.Encode()
	req, err := http.NewRequestWithContext(ctx, s.method, u.String(), nil)
	if err != nil {
		return out, err
	}
	if s.username != "" || s.password != "" {
		req.SetBasicAuth(s.username, s.password)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("metrics query returned HTTP %d", resp.StatusCode)
	}
	var response struct {
		Error   string `json:"error"`
		Results []struct {
			Error  string `json:"error"`
			Series []struct {
				Columns []string `json:"columns"`
				Values  [][]any  `json:"values"`
			} `json:"series"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&response); err != nil {
		return out, err
	}
	if response.Error != "" {
		return out, fmt.Errorf("metrics query failed")
	}
	for _, result := range response.Results {
		if result.Error != "" {
			return out, fmt.Errorf("metrics aggregation failed")
		}
		for _, series := range result.Series {
			for _, row := range series.Values {
				var stamp time.Time
				for i, key := range series.Columns {
					if key == "time" && i < len(row) {
						if raw, ok := row[i].(string); ok {
							stamp, _ = time.Parse(time.RFC3339Nano, raw)
						}
					}
				}
				for i, key := range series.Columns {
					if i >= len(row) {
						continue
					}
					if n, ok := row[i].(float64); ok {
						out.numbers[key] = n
						if key == "first_request" {
							out.first = stamp
						}
						if key == "last_request" {
							out.last = stamp
						}
					}
				}
			}
		}
	}
	return out, nil
}

func (s *MetricsService) executionMetricsV2(ctx context.Context, run, cluster, namespace, from, to string) (requestAggregates, error) {
	out := requestAggregates{numbers: make(map[string]float64)}
	q := fmt.Sprintf(`
base = (measurement) => from(bucket: %s)
  |> range(start: time(v: %q), stop: time(v: %q))
  |> filter(fn: (r) => r["_measurement"] == measurement and r["_field"] == "value")
  |> filter(fn: (r) => exists r.test_run_id and exists r.cluster and exists r.namespace and
      r.test_run_id == %q and r.cluster == %q and r.namespace == %q)
  |> group(columns: [])

latency = base(measurement: "http_req_duration")
errors = base(measurement: "http_req_failed")
requests = base(measurement: "http_reqs")
ordered = requests |> sort(columns: ["_time"])
latency |> toFloat() |> quantile(q: 0.95, method: "exact_selector") |> yield(name: "p95")
latency |> count() |> yield(name: "latency_count")
errors |> toFloat() |> mean() |> yield(name: "error_rate")
errors |> count() |> yield(name: "failure_count")
requests |> sum() |> yield(name: "requests")
ordered |> first() |> yield(name: "first_request")
ordered |> last() |> yield(name: "last_request")
`, strings.ReplaceAll(strconv.Quote(s.bucket), "${", "\\${"), from, to, run, cluster, namespace)
	result, err := s.client.QueryAPI(s.org).Query(ctx, q)
	if err != nil {
		return out, err
	}
	defer result.Close()
	for result.Next() {
		row := result.Record()
		switch row.Result() {
		case "first_request":
			out.first = row.Time()
		case "last_request":
			out.last = row.Time()
		default:
			switch n := row.Value().(type) {
			case float64:
				out.numbers[row.Result()] = n
			case int64:
				out.numbers[row.Result()] = float64(n)
			case uint64:
				out.numbers[row.Result()] = float64(n)
			}
		}
	}
	return out, result.Err()
}
