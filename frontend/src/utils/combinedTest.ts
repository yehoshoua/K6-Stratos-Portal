import type { K6Stage } from "./k6ScriptStages";
export type CombinedAction = "http" | "pod_kill" | "network_latency" | "network_error" | "request_loss" | "network_outage";
export interface CombinedTest {
  stages?: K6Stage[];
  faults?: Partial<Record<Exclude<CombinedAction, "http">, Partial<FaultSettings>>>;
  actions: CombinedAction[];
  url: string;
  vus: number;
  duration: number;
  labelKey: string;
  labelValue: string;
  podCount: number;
  killStart: number;
  latencyStart: number;
  latencyDuration: number;
  latencyMs: number;
  port: number;
  errorRate: number;
  errorCode: number;
}
export type FaultSettings = Pick<CombinedTest, "labelKey" | "labelValue" | "podCount" | "killStart" | "latencyStart" | "latencyDuration" | "latencyMs" | "port" | "errorRate" | "errorCode">;
export const startingStages = [{duration: "5s", target: 1}, {duration: "20s", target: 1}, {duration: "5s", target: 0}];
export function stageSeconds(stage: K6Stage) {
  const match = /^(?:(\d+)m)?(?:(\d+)s)?$/.exec(stage.duration);
  return match ? Number(match[1] || 0) * 60 + Number(match[2] || 0) : 0;
}
export const defaultCombinedTest: CombinedTest = {
  actions: ["http"], url: "", vus: 10, duration: 60,
  labelKey: "app", labelValue: "", podCount: 1, killStart: 20,
  latencyStart: 10, latencyDuration: 30, latencyMs: 200, port: 80,
  errorRate: 10, errorCode: 503,
};
export const hasChaos = (value: CombinedTest) => value.actions.some(a => a !== "http");
const integer = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
const labelPart = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
function validLabelKey(key: string) {
  const parts = key.split("/");
  const name = parts.pop()!;
  return parts.length <= 1 && name.length <= 63 && labelPart.test(name) && (!parts.length ||
    (parts[0].length <= 253 && parts[0].split(".").every(p => p.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(p))));
}
export function combinedTestError(value: CombinedTest): "combinedSelect" | "combinedInvalid" | "combinedTiming" | "" {
  if (!value.actions.length) return "combinedSelect";
  if (value.actions.includes("http")) {
    try {
      const url = new URL(value.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "combinedInvalid";
    } catch { return "combinedInvalid"; }
    if (value.stages && (!value.stages.length || !value.stages.some(s => s.target > 0) ||
      value.stages.some(s => !integer(s.target, 0, 10000) || !stageSeconds(s)))) return "combinedInvalid";
    if (!integer(value.vus, 1, 10000) || !integer(value.duration, 1, 86400)) return "combinedInvalid";
  }
  for (const action of value.actions) {
    if (action === "http") continue;
    const scoped = { ...value, ...value.faults?.[action], actions: [action] };
    const issue = validateFault(scoped, value.actions.includes("http"));
    if (issue) return issue;
  }
  return "";
}
function validateFault(value: CombinedTest, withLoad: boolean): "combinedInvalid" | "combinedTiming" | "" {
  if (hasChaos(value) && (!validLabelKey(value.labelKey) || !labelPart.test(value.labelValue) || value.labelValue.length > 63)) return "combinedInvalid";
  if (value.actions.includes("pod_kill") && (!integer(value.podCount, 1, 1000) || !integer(value.killStart, 0, 86400))) return "combinedInvalid";
  if (value.actions.some(a => ["network_latency", "network_error", "request_loss", "network_outage"].includes(a)) && (!integer(value.latencyStart, 0, 86400) || !integer(value.latencyDuration, 1, 86400) || !integer(value.port, 1, 65535) || value.port === 8000)) return "combinedInvalid";
  if (value.actions.includes("network_latency") && !integer(value.latencyMs, 1, 60000)) return "combinedInvalid";
  if (value.actions.some(a => ["network_error", "request_loss", "network_outage"].includes(a)) && !integer(value.errorCode, 400, 599)) return "combinedInvalid";
  if (value.actions.some(a => ["network_error", "request_loss"].includes(a)) && !integer(value.errorRate, 1, 100)) return "combinedInvalid";
  if (withLoad && (
    (value.actions.includes("pod_kill") && value.killStart >= value.duration) ||
    (value.actions.some(a => ["network_latency", "network_error", "request_loss", "network_outage"].includes(a)) && value.latencyStart + value.latencyDuration > value.duration)
  )) return "combinedTiming";
  return "";
}

// Each fault gets one dedicated VU and one iteration; HTTP continues independently.
// PodDisruptor API: https://grafana.com/docs/k6/latest/testing-guides/injecting-faults-with-xk6-disruptor/xk6-disruptor/poddisruptor/
export function generateCombinedScript(value: CombinedTest, context: { cluster: string; namespace: string; run: string }): string {
  const imports: string[] = [];
  const functions: string[] = [];
  const scenarios: Record<string, unknown> = {};
  const selector = (settings: FaultSettings) => JSON.stringify({ namespace: context.namespace, select: { labels: { [settings.labelKey]: settings.labelValue } } });
  const settings = (id: Exclude<CombinedAction, "http">) => ({ ...value, ...value.faults?.[id] });
  if (value.actions.includes("http")) {
    imports.push("import http from 'k6/http';", "import { check, sleep } from 'k6';");
    scenarios.http = value.stages ? { executor: "ramping-vus", exec: "httpLoad", startVUs: 0, stages: value.stages, gracefulStop: "5s" } : { executor: "constant-vus", exec: "httpLoad", vus: value.vus, duration: `${value.duration}s`, gracefulStop: "5s" };
    functions.push(`export function httpLoad() {
  const response = http.get(${JSON.stringify(value.url)}, { tags: { name: 'combined-http' } });
  check(response, { 'HTTP status is 2xx': (r) => r.status >= 200 && r.status < 300 });
  sleep(1);
}`);
  }
  if (hasChaos(value)) imports.push("import { PodDisruptor } from 'k6/x/disruptor';");
  if (value.actions.includes("pod_kill")) {
    const fault = settings("pod_kill");
    scenarios.pod_kill = { executor: "shared-iterations", exec: "podKill", vus: 1, iterations: 1, startTime: `${fault.killStart}s`, maxDuration: "60s", gracefulStop: "5s" };
    functions.push(`export function podKill() {
  const disruptor = new PodDisruptor(${selector(fault)});
  disruptor.terminatePods({ count: ${fault.podCount} });
}`);
  }
  if (value.actions.includes("network_latency")) {
    const fault = settings("network_latency");
    scenarios.network_latency = { executor: "shared-iterations", exec: "networkLatency", vus: 1, iterations: 1, startTime: `${fault.latencyStart}s`, maxDuration: `${fault.latencyDuration + 60}s`, gracefulStop: "5s" };
    functions.push(`export function networkLatency() {
  const disruptor = new PodDisruptor(${selector(fault)});
  disruptor.injectHTTPFaults({ port: ${fault.port}, averageDelay: '${fault.latencyMs}ms' }, '${fault.latencyDuration}s');
}`);
  }
  for (const action of ["network_error", "request_loss", "network_outage"] as const) {
    if (!value.actions.includes(action)) continue;
    const fault = settings(action);
    const rate = action === "network_outage" ? 1 : fault.errorRate / 100;
    scenarios[action] = { executor: "shared-iterations", exec: action, vus: 1, iterations: 1, startTime: `${fault.latencyStart}s`, maxDuration: `${fault.latencyDuration + 60}s`, gracefulStop: "5s" };
    functions.push(`export function ${action}() {
  const disruptor = new PodDisruptor(${selector(fault)});
  disruptor.injectHTTPFaults({ port: ${fault.port}, errorCode: ${fault.errorCode}, errorRate: ${rate} }, '${fault.latencyDuration}s');
}`);
  }
  const options = { scenarios, tags: { cluster: context.cluster, namespace: context.namespace, test_run_id: context.run } };
  return `${imports.join("\n")}\n\nexport const options = ${JSON.stringify(options, null, 2)};\noptions.tags.test_run_id = __ENV.STRATOS_RUN_ID || options.tags.test_run_id;\n\n${functions.join("\n\n")}\n`;
}
