export interface ClusterAddonInfo {
  name: string;
  current: string;
  recommended: string;
  status: string;
}

const BASE_URL = '/api';

async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, options);
  if (res.status === 401 && typeof window !== 'undefined') {
    if (!url.includes('/auth/login') && !url.includes('/auth/sso')) {
      localStorage.removeItem('token');
      localStorage.removeItem('username');
      localStorage.removeItem('role');
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
  }
  return res;
}

function getHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (typeof window !== 'undefined') {
    const ws = localStorage.getItem('active_workspace_id');
    if (ws) {
      headers['X-Workspace-ID'] = ws;
    }
  }
  return headers;
}

export interface ClusterConfig {
  local_context?: string;
  id: string;
  name: string;
  api_server_url: string;
  auth_type: string;
  ca_cert_base64?: string;
  created_at: string;
  kubernetes_version?: string;
  region?: string;
  aws_account_id?: string;
  namespaces?: string;
  k6_operator_installed?: boolean;
  workspace_id?: string;
}

export interface InfluxServerConfig {
  id: string;
  name: string;
  version: string;
  url: string;
  token?: string;
  has_token?: boolean;
  has_password?: boolean;
  org?: string;
  bucket: string;
  username?: string;
  password?: string;
  method?: string;
  is_active: boolean;
  created_at: string;
  env_defined?: boolean;
}

export type K6TemplateType = 'cronjob' | 'job' | 'testrun';

export interface K6Template {
  id: string;
  name: string;
  template_type: K6TemplateType;
  parallelism: number;
  script_name: string;
  script_file: string;
  runner_image?: string;
  cpu_limit: string;
  mem_limit: string;
  script_content: string;
  created_at: string;
  sla_thresholds?: string;
  schedule_enabled?: boolean;
  schedule_cron_expression?: string;
  schedule_active?: boolean;
  schedule_cluster_id?: string;
  schedule_namespace?: string;
  workspace_id?: string;
}

export interface EcrCheck {
  exists: boolean;
  repository: string;
  registry: string;
  image: string;
  message?: string;
}

export interface TestSchedule {
  id?: number;
  name: string;
  cluster_id: string;
  namespace: string;
  template_id: string;
  cron_expression: string;
  active: boolean;
  created_at?: string;
}

export type CreateScheduleInput = Omit<TestSchedule, 'id' | 'created_at'> & {
  enforce_round_hour?: boolean;
};

export interface K6Report {
  key: string;
  cluster_id: string;
  namespace: string;
  template_id: string;
  run_name: string;
  timestamp: number;
}

export interface TestAlert {
  id: number;
  test_run_id: string;
  metric: string;
  threshold: string;
  value: number;
  timestamp: string;
}

export interface UserWorkspaceMembership {
  workspace_id: string;
  workspace_name?: string;
  username: string;
  role: string;
  source?: 'manual' | 'sso' | string;
}

export interface User {
  username: string;
  role: string;
  created_at: string;
  workspaces?: UserWorkspaceMembership[];
}

export interface WorkspaceGroupMapping {
  workspace_id: string;
  idp_group: string;
  role: string;
}

export interface SSOConfig {
  name: string;
  enabled: boolean;
  issuer_url: string;
  client_id: string;
  client_secret?: string;
  has_client_secret?: boolean;
  redirect_uri: string;
  admin_groups?: string;
  editor_groups?: string;
}

export interface APIToken {
  token_hash: string;
  name: string;
  role: string;
  scopes?: string;
  owned_by?: string;
  created_at: string;
  expires_at?: string;
  token?: string;
}

export interface RunDefaults {
  output_args: string;
  use_output: boolean;
  use_image: boolean;
  image_url: string;
  env_vars: { key: string; value: string }[];
}


export interface K6CRD {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace: string;
    creationTimestamp: string;
  };
  spec: any;
  status?: {
    stage: string;
    active?: boolean;
    suspended?: boolean;
  };
}

export interface BatchWorkload extends K6CRD {
  cluster_id: string;
}

export interface K8sPod {
  namespace?: string;
  labels?: Record<string, string>;
  name: string;
  status: string;
  ports?: number[];
}

export interface TestRunSummary {
  test_run_id: string;
  start_time: string;
  duration_seconds: number;
  max_vus: number;
  avg_req_duration_ms: number;
  cluster?: string;
  namespace?: string;
}

export interface S3TestPayloadMetadata {
  alias: string;
  mountPath: string;
  size: number;
  mediaType?: string;
  versionId?: string;
  etag?: string;
  versionPolicy: "pinned" | "latest";
}

export interface TelemetryPoint {
  timestamp: string;
  metric: string;
  value: number;
}

// --- Guardian multi-agent validation runtime ---

export type GuardianSubjectType = 'test_launch' | 'schedule_create' | 'rbac_change' | 'token_grant';
export type GuardianSeverity = 'info' | 'warn' | 'block';
export type GuardianVerdict = 'pending' | 'pass' | 'warn' | 'block';

export interface GuardianFinding {
  agent: string;
  severity: GuardianSeverity;
  category: string;
  message: string;
  suggested_fix?: string;
  raw?: string;
}

export interface GuardianValidateRequest {
  subject_type: GuardianSubjectType;
  subject_ref: string;
  cluster_id?: string;
  namespace?: string;
  environment?: string;
  payload?: Record<string, unknown>;
}

export interface GuardianRun {
  id: string;
  subject_type: GuardianSubjectType;
  subject_ref: string;
  requested_by: string;
  cluster_id?: string;
  namespace?: string;
  environment?: string;
  overall_verdict: GuardianVerdict;
  overall_score: number;
  overridden: boolean;
  override_by?: string;
  override_note?: string;
  created_at: string;
  completed_at?: string;
}

export interface GuardianStreamEvent {
  finding?: GuardianFinding;
  done?: boolean;
  report?: { verdict: GuardianVerdict; score: number; findings: GuardianFinding[] };
}

export interface FleetClusterStatus {
  cluster_id: string;
  cluster_name: string;
  region?: string;
  online: boolean;
  active_runs: number;
}

export interface FleetSummary {
  total_accounts: number;
  total_clusters: number;
  clusters_online: number;
  active_test_runs: number;
  active_schedules: number;
  open_guardian_blocks: number;
  recent_alerts: number;
  clusters: FleetClusterStatus[];
}

export interface AuditLogEntry {
  id: number;
  action: string;
  actor: string;
  target?: string;
  metadata?: string;
  ip_address?: string;
  created_at: string;
}

export interface ExecutionHistoryItem {
  id: string;
  cluster_id: string;
  namespace: string;
  kind: "Job" | "TestRun";
  name: string;
  status: "pending" | "running" | "succeeded" | "failed" | "stopped" | "removed" | "unknown";
  trigger: "manual" | "scheduled";
  parallelism: number;
  runner_image: string;
  created_ms: number;
  finished_ms?: number;
}

export interface ExecutionHistoryPage {
  runs: ExecutionHistoryItem[];
  next: string;
}

export type ExecutionVerdict = "pass" | "regression" | "inconclusive";

export interface ExecutionSignal {
  metric: "p95" | "error_rate" | "throughput";
  unit: "percent" | "percentage_points";
  baseline: number | null;
  candidate: number | null;
  delta: number | null;
  tolerance: number;
  verdict: ExecutionVerdict | "missing";
}

export interface ExecutionComparison {
  verdict: ExecutionVerdict;
  reason?: "configuration" | "metrics" | "query" | "candidate_failed";
  signals: ExecutionSignal[];
}

export const api = {
  async getExecutionHistory(
    filters: { before?: string; cluster_id?: string; namespace?: string },
    signal?: AbortSignal,
  ): Promise<ExecutionHistoryPage> {
    const query = new URLSearchParams();
    if (filters.before) query.set("before", filters.before);
    if (filters.cluster_id) query.set("cluster_id", filters.cluster_id);
    if (filters.namespace) query.set("namespace", filters.namespace);
    const res = await apiFetch(`${BASE_URL}/v1/executions?${query}`, { headers: getHeaders(), signal });
    if (!res.ok) throw new Error("Unable to load execution history");
    return res.json();
  },

  async compareExecutions(
    id: string,
    baseline: string,
    signal?: AbortSignal,
  ): Promise<ExecutionComparison> {
    const query = new URLSearchParams({ baseline });
    const res = await apiFetch(`${BASE_URL}/v1/executions/${encodeURIComponent(id)}/compare?${query}`, {
      headers: getHeaders(), signal,
    });
    if (!res.ok) throw new Error("Unable to compare executions");
    return res.json();
  },

  // Auth
  async login(username: string, password: string) {
    const res = await apiFetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Login failed' }));
      throw new Error(err.error || 'Login failed');
    }
    const data = await res.json();
	localStorage.removeItem('token'); // Remove sessions created by older versions.
    localStorage.setItem('username', data.username);
    localStorage.setItem('role', data.role);
    return data;
  },

  async logout() {
    await apiFetch(`${BASE_URL}/auth/logout`, { method: 'POST' }).catch(() => undefined);
	localStorage.removeItem('token');
    localStorage.removeItem('username');
    localStorage.removeItem('role');
  },

  async getMe() {
    const res = await apiFetch(`${BASE_URL}/auth/me`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Not authenticated');
    return res.json();
  },

  // Clusters
  async getClusters(): Promise<ClusterConfig[]> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch clusters');
    return res.json();
  },

  async registerCluster(cluster: Omit<ClusterConfig, 'id' | 'created_at'> & { raw_secret: string }): Promise<ClusterConfig> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(cluster),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to register cluster' }));
      throw new Error(err.error || 'Failed to register cluster');
    }
    return res.json();
  },

  async updateCluster(id: string, cluster: Omit<ClusterConfig, 'id' | 'created_at'> & { raw_secret?: string }): Promise<ClusterConfig> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(cluster),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update cluster' }));
      throw new Error(err.error || 'Failed to update cluster');
    }
    return res.json();
  },

  async deleteCluster(id: string): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Failed to delete cluster');
  },

  async getNamespaces(clusterId: string, discover = false): Promise<string[]> {
    const query = discover ? '?discover=true' : '';
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/namespaces${query}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Namespace discovery failed');
    return res.json();
  },

  async getServiceAccounts(clusterId: string, namespace: string): Promise<string[]> {
    const params = new URLSearchParams({ namespace });
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/service-accounts?${params.toString()}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Service account discovery failed');
    return res.json();
  },

  async getClusterAddons(clusterId: string): Promise<ClusterAddonInfo[]> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/addons`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Add-on check failed');
    return res.json();
  },

  async upgradeClusterAddon(clusterId: string, addonName: string, recommendedVersion: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/addons/${addonName}/upgrade`, {
      method: 'POST',
      headers: { ...getHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ recommended_version: recommendedVersion }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to upgrade addon' }));
      throw new Error(err.error || 'Failed to upgrade addon');
    }
    return res.json();
  },

  async getPodMetrics(clusterId: string, podName: string, namespace: string): Promise<{ cpu: string; memory: string }> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/pods/${podName}/metrics?namespace=${namespace}`, { headers: getHeaders() });
    if (!res.ok) {
      return { cpu: '0m', memory: '0Mi' };
    }
    return res.json();
  },

  async getWorkspaces(): Promise<{ id: string; name: string; created_at: string }[]> {
    const res = await apiFetch(`${BASE_URL}/workspaces`, { headers: getHeaders() });
    if (!res.ok) return [];
    return res.json();
  },

  async createWorkspace(id: string, name: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/workspaces`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ id, name })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to create workspace');
    }
    return res.json();
  },

  async deleteWorkspace(id: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${id}`, {
      method: 'DELETE',
      headers: getHeaders()
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to delete workspace');
    }
    return res.json();
  },

  async getWorkspaceMembers(workspaceId: string): Promise<{ workspace_id: string; username: string; role: string; source?: string }[]> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${workspaceId}/members`, { headers: getHeaders() });
    if (!res.ok) return [];
    return res.json();
  },

  async addWorkspaceMember(workspaceId: string, username: string, role: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${workspaceId}/members`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ username, role })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to add workspace member');
    }
    return res.json();
  },

  async updateWorkspaceMember(workspaceId: string, username: string, role: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${workspaceId}/members/${encodeURIComponent(username)}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify({ role }),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to update workspace member');
    }
    return res.json();
  },

  async deleteWorkspaceMember(workspaceId: string, username: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${workspaceId}/members/${encodeURIComponent(username)}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to remove workspace member');
    }
    return res.json();
  },

  async getWorkspaceGroupMappings(workspaceId: string): Promise<WorkspaceGroupMapping[]> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${workspaceId}/group-mappings`, { headers: getHeaders() });
    if (!res.ok) return [];
    return res.json();
  },

  async addWorkspaceGroupMapping(workspaceId: string, idpGroup: string, role: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${workspaceId}/group-mappings`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ idp_group: idpGroup, role }),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to add SSO group mapping');
    }
    return res.json();
  },

  async deleteWorkspaceGroupMapping(workspaceId: string, idpGroup: string): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/workspaces/${workspaceId}/group-mappings/${encodeURIComponent(idpGroup)}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to delete SSO group mapping');
    }
    return res.json();
  },

  async getUserWorkspaces(username: string): Promise<UserWorkspaceMembership[]> {
    const res = await apiFetch(`${BASE_URL}/settings/users/${encodeURIComponent(username)}/workspaces`, { headers: getHeaders() });
    if (!res.ok) return [];
    return res.json();
  },

  async listFiles(): Promise<{ filename: string; fileId?: string; size_bytes: number; uploaded_at: string }[]> {
    const res = await apiFetch(`${BASE_URL}/files`, { headers: getHeaders() });
    if (!res.ok) return [];
    return res.json();
  },

  async uploadFile(formData: FormData): Promise<{ status: string; filename: string; fileId?: string; path: string }> {
    const headers = getHeaders();
    if (headers && typeof headers === 'object' && 'Content-Type' in headers) {
      delete (headers as any)['Content-Type'];
    }
    const res = await apiFetch(`${BASE_URL}/files/upload`, {
      method: 'POST',
      headers,
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to upload file' }));
      throw new Error(err.error || 'Failed to upload file');
    }
    return res.json();
  },

  async checkEcrRepo(clusterId: string, image: string): Promise<EcrCheck> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/ecr/check?image=${encodeURIComponent(image)}`, { headers: getHeaders() });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to check ECR repository' }));
      throw new Error(err.error || 'Failed to check ECR repository');
    }
    return res.json();
  },

  async resolveClusterImage(clusterId: string, image: string): Promise<string> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/resolve-image?image=${encodeURIComponent(image)}`, { headers: getHeaders() });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to resolve cluster image' }));
      throw new Error(err.error || 'Failed to resolve cluster image');
    }
    const data = await res.json();
    return data.image || image;
  },

  async getConfigMap(clusterId: string, name: string, namespace = 'default'): Promise<{ name: string; namespace?: string; data: Record<string, string> }> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/configmaps/${name}?namespace=${namespace}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch ConfigMap');
    return res.json();
  },

  async listConfigMaps(clusterId: string, namespace = 'default'): Promise<{ name: string; namespace?: string; data: Record<string, string> }[]> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/configmaps?namespace=${namespace}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to list ConfigMaps');
    return res.json();
  },

  async deleteConfigMap(clusterId: string, name: string, namespace = 'default'): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/configmaps/${name}?namespace=${namespace}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Failed to delete ConfigMap');
  },

  async createConfigMap(clusterId: string, namespace = 'default', body: { name: string; fileName: string; scriptContent: string }): Promise<{ name: string; data: Record<string, string> }> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/configmaps?namespace=${namespace}`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('Failed to create ConfigMap');
    return res.json();
  },

  async updateConfigMap(clusterId: string, name: string, data: Record<string, string>, namespace = 'default'): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/configmaps/${name}?namespace=${namespace}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify({ data }),
    });
    if (!res.ok) throw new Error('Failed to update ConfigMap');
  },

  async getOperatorStatus(): Promise<{ status: 'ready' | 'degraded' | 'unavailable'; accessible_count: number; deployed_count: number; total_count: number }> {
    const res = await apiFetch(`${BASE_URL}/k8s/operator-status`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch operator status');
    return res.json();
  },

  async getActiveTests(): Promise<{ active_count: number; first_active: string }> {
    const res = await apiFetch(`${BASE_URL}/k8s/active-tests`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch active tests count');
    return res.json();
  },

  // K6 CRDs
  async getCRDs(clusterId: string, namespace = 'default'): Promise<K6CRD[]> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/crds?namespace=${namespace}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch K6 CRDs');
    return res.json();
  },

  async getTestPayloadCapabilities(clusterId: string, namespace: string, signal: AbortSignal): Promise<{ enabled?: boolean; local?: boolean }> {
    const query = new URLSearchParams({ namespace });
    const response = await apiFetch(`${BASE_URL}/k8s/clusters/${encodeURIComponent(clusterId)}/crds/s3-payload-capability?${query}`, { signal, headers: getHeaders() });
    return response.ok ? response.json() : {};
  },

  async checkS3TestPayloads(clusterId: string, namespace: string, body: unknown, signal: AbortSignal): Promise<S3TestPayloadMetadata[]> {
    const query = new URLSearchParams({ namespace });
    const response = await apiFetch(`${BASE_URL}/k8s/clusters/${encodeURIComponent(clusterId)}/crds/s3-payload-preflight?${query}`, {
      method: "POST", signal, headers: getHeaders(), body: JSON.stringify(body),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || "S3 preflight failed", { cause: result.code || (response.status === 403 ? "s3_denied" : response.status === 400 ? "s3_invalid" : "s3_failed") });
    }
    return response.json();
  },

  async createCRD(clusterId: string, namespace = 'default', spec: any): Promise<K6CRD> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/crds?namespace=${namespace}`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(spec),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to create K6 CRD', { cause: errData.code });
    }
    return res.json();
  },

  async deleteCRD(clusterId: string, name: string, namespace = 'default', kind?: 'TestRun' | 'Job' | 'CronJob'): Promise<void> {
    const params = new URLSearchParams({ namespace });
    if (kind) params.set('kind', kind);
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/crds/${name}?${params.toString()}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Failed to delete K6 CRD');
  },

  async getBatchWorkloads(clusterId: string, namespace = 'default'): Promise<K6CRD[]> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/batch-workloads?namespace=${namespace}`, {
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({} as { error?: string }));
      const detail = err.error || (res.status === 404
        ? 'batch-workloads API not found — restart the backend to pick up the latest routes'
        : `HTTP ${res.status}`);
      throw new Error(detail);
    }
    return res.json();
  },

  async toggleBatchCronJob(clusterId: string, name: string, namespace = 'default'): Promise<K6CRD> {
    const res = await apiFetch(
      `${BASE_URL}/k8s/clusters/${clusterId}/batch-workloads/cronjobs/${name}/toggle?namespace=${namespace}`,
      { method: 'POST', headers: getHeaders() },
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to toggle CronJob');
    }
    return res.json();
  },

  async updateSchedule(id: number, schedule: CreateScheduleInput): Promise<TestSchedule> {
    const res = await apiFetch(`${BASE_URL}/settings/schedules/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(schedule),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to update schedule');
    }
    return res.json();
  },

  // InfluxDB telemetry runs
  async getInfluxStatus(): Promise<{ configured: boolean }> {
    const res = await apiFetch(`${BASE_URL}/influx/status`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch InfluxDB status');
    return res.json();
  },

  async getTestRuns(): Promise<TestRunSummary[]> {
    const res = await apiFetch(`${BASE_URL}/influx/runs`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch test runs');
    return res.json();
  },

  async getRunMetrics(
    runId: string, 
    metric: 'vus' | 'http_req_duration' | 'error_rate', 
    range = '1h',
    start?: string,
    stop?: string,
    cluster?: string,
    namespace?: string,
    readOnly = false
  ): Promise<TelemetryPoint[]> {
    let url = `${BASE_URL}/influx/runs/${runId}/metrics?metric=${metric}`;
    if (start && stop) {
      url += `&start=${encodeURIComponent(start)}&stop=${encodeURIComponent(stop)}`;
    } else {
      url += `&range=${range}`;
    }
    if (readOnly) url += '&read_only=true';
    if (cluster) {
      url += `&cluster=${encodeURIComponent(cluster)}`;
    }
    if (namespace) {
      url += `&namespace=${encodeURIComponent(namespace)}`;
    }
    const res = await apiFetch(url, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch run metrics');
    return res.json();
  },

  // Settings (Admin only)
  async getLocalContexts(): Promise<{ contexts: { context_name: string; cluster_name: string; api_server_url: string; is_current: boolean }[]; current_context: string }> {
    const res = await apiFetch(`${BASE_URL}/k8s/local-contexts`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch local contexts');
    return res.json();
  },

  async getInfluxConfig(): Promise<InfluxServerConfig> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch InfluxDB config');
    return res.json();
  },

  async setInfluxConfig(config: Omit<InfluxServerConfig, 'id' | 'is_active' | 'created_at'>): Promise<{ success: boolean; warning?: string }> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(config),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update InfluxDB config' }));
      throw new Error(err.error || 'Failed to update InfluxDB config');
    }
    return res.json();
  },

  async testInfluxConfig(config: Omit<InfluxServerConfig, 'id' | 'is_active' | 'created_at'>): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb/test`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(config),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Connection check failed' }));
      throw new Error(err.error || 'Connection check failed');
    }
  },

  // Multi-server InfluxDB endpoints
  async getInfluxServers(): Promise<InfluxServerConfig[]> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb/servers`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch InfluxDB servers');
    return res.json();
  },

  async createInfluxServer(config: Omit<InfluxServerConfig, 'id' | 'is_active' | 'created_at'>): Promise<InfluxServerConfig> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb/servers`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(config),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create InfluxDB server' }));
      throw new Error(err.error || 'Failed to create InfluxDB server');
    }
    return res.json();
  },

  async updateInfluxServer(id: string, config: Omit<InfluxServerConfig, 'id' | 'is_active' | 'created_at'>): Promise<InfluxServerConfig> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb/servers/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(config),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update InfluxDB server' }));
      throw new Error(err.error || 'Failed to update InfluxDB server');
    }
    return res.json();
  },

  async deleteInfluxServer(id: string): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb/servers/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete InfluxDB server' }));
      throw new Error(err.error || 'Failed to delete InfluxDB server');
    }
  },

  async activateInfluxServer(id: string): Promise<InfluxServerConfig> {
    const res = await apiFetch(`${BASE_URL}/settings/influxdb/servers/${id}/activate`, {
      method: 'POST',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to activate InfluxDB server' }));
      throw new Error(err.error || 'Failed to activate InfluxDB server');
    }
    return res.json();
  },

  // K6 Run Templates
  async getTemplates(): Promise<K6Template[]> {
    const res = await apiFetch(`${BASE_URL}/settings/templates`, { headers: getHeaders() });
    if (!res.ok) {
      const bodyText = await res.text();
      try {
        const err = JSON.parse(bodyText);
        throw new Error(err.error || bodyText || 'Failed to fetch K6 templates');
      } catch {
        throw new Error(bodyText || 'Failed to fetch K6 templates');
      }
    }
    return res.json();
  },

  async createTemplate(template: Omit<K6Template, 'id' | 'created_at'>): Promise<K6Template> {
    const res = await apiFetch(`${BASE_URL}/settings/templates`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(template),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create template' }));
      throw new Error(err.error || 'Failed to create template');
    }
    return res.json();
  },

  async updateTemplate(id: string, template: Omit<K6Template, 'id' | 'created_at'>): Promise<K6Template> {
    const res = await apiFetch(`${BASE_URL}/settings/templates/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(template),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update template' }));
      throw new Error(err.error || 'Failed to update template');
    }
    return res.json();
  },

  async deleteTemplate(id: string): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/settings/templates/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete template' }));
      throw new Error(err.error || 'Failed to delete template');
    }
  },

  // Local Users
  async getUsers(): Promise<User[]> {
    const res = await apiFetch(`${BASE_URL}/settings/users`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch users');
    return res.json();
  },

  async createUser(user: Omit<User, 'created_at'> & { password?: string }): Promise<User> {
    const res = await apiFetch(`${BASE_URL}/settings/users`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(user),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create user' }));
      throw new Error(err.error || 'Failed to create user');
    }
    return res.json();
  },

  async updateUser(username: string, user: { password?: string; role?: string }): Promise<User> {
    const res = await apiFetch(`${BASE_URL}/settings/users/${encodeURIComponent(username)}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(user),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to update user' }));
      throw new Error(err.error || 'Failed to update user');
    }
    return res.json();
  },

  async deleteUser(username: string): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/settings/users/${username}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete user' }));
      throw new Error(err.error || 'Failed to delete user');
    }
  },

  // SSO Settings & Authentication
  async getSSOConfig(): Promise<SSOConfig> {
    const res = await apiFetch(`${BASE_URL}/settings/sso`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch SSO configuration');
    return res.json();
  },

  async saveSSOConfig(config: SSOConfig): Promise<SSOConfig> {
    const res = await apiFetch(`${BASE_URL}/settings/sso`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(config),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to save SSO configuration' }));
      throw new Error(err.error || 'Failed to save SSO configuration');
    }
    return res.json();
  },

  async getSSOStatus(): Promise<{ enabled: boolean; name?: string }> {
    const res = await apiFetch(`${BASE_URL}/auth/sso/status`);
    if (!res.ok) throw new Error('Failed to fetch SSO status');
    return res.json();
  },

  async getSSOAuthorizeUrl(): Promise<{ url: string }> {
    const res = await apiFetch(`${BASE_URL}/auth/sso/url`);
    if (!res.ok) throw new Error('Failed to fetch SSO authorization URL');
    return res.json();
  },

  async exchangeSSOCode(code: string, state: string): Promise<{ username: string; role: string }> {
    const res = await apiFetch(`${BASE_URL}/auth/sso/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, state }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'SSO token exchange failed' }));
      throw new Error(err.error || 'SSO token exchange failed');
    }
    const data = await res.json();
	localStorage.removeItem('token');
    localStorage.setItem('username', data.username);
    localStorage.setItem('role', data.role);
    return data;
  },

  // API Tokens
  async getAPITokens(): Promise<APIToken[]> {
    const res = await apiFetch(`${BASE_URL}/settings/tokens`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch API tokens');
    return res.json();
  },

  async createAPIToken(name: string, role: string, expiryDays: number): Promise<APIToken> {
    const res = await apiFetch(`${BASE_URL}/settings/tokens`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ name, role, expiry_days: expiryDays }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to generate API token' }));
      throw new Error(err.error || 'Failed to generate API token');
    }
    return res.json();
  },

  async deleteAPIToken(tokenHash: string): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/settings/tokens/${tokenHash}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to delete API token' }));
      throw new Error(err.error || 'Failed to delete API token');
    }
  },

  // Self-service personal tokens (all authenticated users, max 7 days)
  async listMyTokens(): Promise<APIToken[]> {
    const res = await apiFetch(`${BASE_URL}/v1/me/tokens`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch personal tokens');
    return res.json();
  },

  async createMyToken(name: string, expiryDays: number, scopes?: string[]): Promise<APIToken> {
    const body: Record<string, unknown> = { name, expiry_days: expiryDays };
    if (scopes && scopes.length > 0) body.scopes = scopes;
    const res = await apiFetch(`${BASE_URL}/v1/me/tokens`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create personal token' }));
      throw new Error(err.error || 'Failed to create personal token');
    }
    return res.json();
  },

  async revokeMyToken(tokenHash: string): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/v1/me/tokens/${tokenHash}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to revoke personal token' }));
      throw new Error(err.error || 'Failed to revoke personal token');
    }
  },

  // CRD Relaunch
  async relaunchCRD(clusterId: string, name: string, namespace: string, kind?: 'Job' | 'CronJob' | 'TestRun'): Promise<K6CRD> {
    const query = new URLSearchParams({ namespace });
    if (kind) query.set('kind', kind);
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/crds/${name}/relaunch?${query}`, {
      method: 'POST',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to relaunch test');
    }
    return res.json();
  },

  async editBatchCronJob(clusterId: string, name: string, namespace: string, cronExpression: string): Promise<void> {
    const query = new URLSearchParams({ namespace });
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/batch-workloads/cronjobs/${name}?${query}`, {
      method: 'PATCH',
      headers: getHeaders(),
      body: JSON.stringify({ cronExpression }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to update schedule');
    }
  },

  // Schedules CRUD
  async getSchedules(): Promise<TestSchedule[]> {
    const res = await apiFetch(`${BASE_URL}/settings/schedules`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch schedules');
    return res.json();
  },

  async createSchedule(schedule: CreateScheduleInput): Promise<TestSchedule> {
    const res = await apiFetch(`${BASE_URL}/settings/schedules`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(schedule),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to create schedule' }));
      throw new Error(err.error || 'Failed to create schedule');
    }
    return res.json();
  },

  async deleteSchedule(id: number): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/settings/schedules/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Failed to delete schedule');
  },

  async runSchedule(id: number): Promise<{ success: boolean }> {
    const res = await apiFetch(`${BASE_URL}/settings/schedules/${id}/run`, {
      method: 'POST',
      headers: getHeaders()
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to trigger schedule');
    }
    return res.json();
  },

  async toggleSchedule(id: number): Promise<TestSchedule> {
    const res = await apiFetch(`${BASE_URL}/settings/schedules/${id}/toggle`, {
      method: 'POST',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to toggle schedule status');
    }
    return res.json();
  },

  async getReports(): Promise<K6Report[]> {
    const res = await apiFetch(`${BASE_URL}/reports`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch reports');
    return res.json();
  },

  // SLA Alerts
  async getAlerts(): Promise<TestAlert[]> {
    const res = await apiFetch(`${BASE_URL}/influx/alerts`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch SLA alerts');
    return res.json();
  },

  // Pod Logs
  async getPodLogs(clusterId: string, podName: string, namespace: string, follow = false): Promise<string> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/pods/${podName}/logs?namespace=${namespace}&follow=${follow}`, { headers: getHeaders() });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      try {
        const json = JSON.parse(errText);
        throw new Error(json.error || json.message || 'Failed to fetch pod logs');
      } catch {
        throw new Error(errText || 'Failed to fetch pod logs');
      }
    }
    return res.text();
  },

  async listPods(clusterId: string, namespace: string): Promise<K8sPod[]> {
    const res = await apiFetch(`${BASE_URL}/k8s/clusters/${clusterId}/pods?namespace=${namespace}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to list pods');
    return res.json();
  },

  async getRunDefaults(): Promise<RunDefaults> {
    const res = await apiFetch(`${BASE_URL}/settings/defaults`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch run defaults');
    const raw = await res.json();
    return {
      output_args: raw.output_args ?? '',
      use_output:  raw.use_output === 'true',
      use_image:   raw.use_image  === 'true',
      image_url:   raw.image_url   ?? '',
      env_vars:    [],
    };
  },

  async getAppearanceSettings(): Promise<{
    default_color_palette: string;
    default_language: string;
    default_theme: string;
  }> {
    const res = await fetch(`${BASE_URL}/settings/appearance`);
    if (!res.ok) throw new Error('Failed to fetch appearance settings');
    return res.json();
  },

  async saveAppearanceSettings(settings: {
    default_color_palette: string;
    default_language: string;
    default_theme: string;
  }): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/settings/appearance`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(settings),
    });
    if (!res.ok) throw new Error('Failed to save appearance settings');
  },

  async saveRunDefaults(d: RunDefaults): Promise<void> {
    const body = {
      output_args: d.output_args,
      use_output:  d.use_output  ? 'true' : 'false',
      use_image:   d.use_image   ? 'true' : 'false',
      image_url:   d.image_url,
    };
    const res = await apiFetch(`${BASE_URL}/settings/defaults`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to save run defaults');
    }
  },

  // Guardian multi-agent validation runtime
  async guardianValidate(req: GuardianValidateRequest): Promise<{ id: string; stream_url: string; subject_type: string }> {
    const res = await apiFetch(`${BASE_URL}/v1/guardian/validate`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to start Guardian validation' }));
      throw new Error(err.error || 'Failed to start Guardian validation', { cause: err.code });
    }
    return res.json();
  },

  guardianStreamUrl(runId: string): string {
    return `${BASE_URL}/v1/guardian/runs/${runId}/stream`;
  },

  async getGuardianRun(runId: string): Promise<{ run: GuardianRun; findings: GuardianFinding[] }> {
    const res = await apiFetch(`${BASE_URL}/v1/guardian/runs/${runId}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch Guardian run');
    return res.json();
  },

  async listGuardianRuns(limit = 50, offset = 0): Promise<GuardianRun[]> {
    const res = await apiFetch(`${BASE_URL}/v1/guardian/runs?limit=${limit}&offset=${offset}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to list Guardian runs');
    return res.json();
  },

  async overrideGuardianRun(runId: string, note: string): Promise<void> {
    const res = await apiFetch(`${BASE_URL}/v1/guardian/runs/${runId}/override`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ note }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to override Guardian verdict' }));
      throw new Error(err.error || 'Failed to override Guardian verdict');
    }
  },

  // Fleet dashboard
  async getFleetSummary(): Promise<FleetSummary> {
    const res = await apiFetch(`${BASE_URL}/v1/fleet/summary`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch fleet summary');
    return res.json();
  },

  // Audit trail
  async getAuditLogs(limit = 100, offset = 0): Promise<AuditLogEntry[]> {
    const res = await apiFetch(`${BASE_URL}/v1/audit-logs?limit=${limit}&offset=${offset}`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch audit logs');
    return res.json();
  },

  // AWS EKS Auto-Discovery
  async getEKSDiscoveryConfig(): Promise<any> {
    const res = await apiFetch(`${BASE_URL}/settings/eks-discovery`, { headers: getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch EKS Discovery config');
    return res.json();
  },

  async discoverEKSClusters(): Promise<any[]> {
    const res = await apiFetch(`${BASE_URL}/settings/eks-discovery/discover`, {
      method: 'POST',
      headers: getHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'EKS discovery failed' }));
      throw new Error(err.error || 'EKS discovery failed');
    }
    return res.json();
  },

  async syncDiscoveredEKSClusters(clusters: any[]): Promise<{ success: boolean; count: number }> {
    const res = await apiFetch(`${BASE_URL}/settings/eks-discovery/sync`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(clusters),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Sync failed' }));
      throw new Error(err.error || 'Sync failed');
    }
    return res.json();
  },
};
