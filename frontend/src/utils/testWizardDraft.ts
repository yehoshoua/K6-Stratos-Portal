import type { K6Template, RunDefaults, S3TestPayloadMetadata } from "@/services/api";
import { generateCombinedScript, type CombinedTest } from "./combinedTest";
import { generateGuidedScript, httpSummary, withThresholds, type GuidedTest } from "./guidedTest";

export type LaunchKind = "job" | "testrun";
export type EnvironmentEntry = { key: string; value: string };
export type S3PayloadDraft = { id: string; alias: string; bucket: string; key: string; region: string; versionId: string; latest: boolean };
export type InlinePayloadDraft = { id: string; alias: string; content: string; json: boolean; preview: boolean };
export type DatasetFile = { filename: string; fileId?: string; size_bytes: number };
type S3PayloadSource = Pick<S3PayloadDraft, "bucket" | "key" | "region"> & { type: "s3"; versionId?: string; versionPolicy?: "pinned" | "latest" };
export type PayloadDescriptor<Source = S3PayloadSource | { type: "upload"; fileId: string } |
  { type: "inline"; content: string; encoding: "text"; mediaType: "application/json" | "text/plain" }> = {
  id: string; alias: string; source: Source;
};
export type WizardReview = { rows: readonly (readonly [label: string, value: string])[]; environment: readonly { name: string; display: string }[] };
export type SectionIssue = readonly [section: 0 | 1 | 2 | 3 | 4, message: string];
export type WizardScript =
  | { mode: "manual"; source: string }
  | { mode: "guided"; options: GuidedTest; quickGoal?: boolean }
  | { mode: "combined"; options: CombinedTest; includeSummary: boolean };

export type TestWizardDraft = {
  name: string;
  resourceName: string;
  template?: Pick<K6Template, "script_name" | "script_file">;
  script: WizardScript;
  preparedScript: string;
  override: { value: string; baseline: string } | null;
  runner: { image: string; cpu: string; memory: string; parallelism: number; serviceAccount: string; environment: EnvironmentEntry[]; output: string; useDefaultOutput?: boolean };
  execution: { kind: LaunchKind } | { kind: "cronjob"; cron: string };
  payloads: PayloadDescriptor[];
  datasetFiles: string[];
};

export const wizardDefaults = { parallelism: 1, cpu: "500m", memory: "512Mi" };
export const emptyRunDefaults: RunDefaults = { use_output: false, output_args: "", use_image: false, image_url: "", env_vars: [] };

export function normalizeRunDefaults(defaults: RunDefaults) {
  return { image: defaults.use_image ? defaults.image_url : "", output: defaults.use_output ? defaults.output_args : "", environment: defaults.env_vars ?? [] };
}

export function sanitizeK8sName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 52) || "k6-test";
}

export function extractEnvVarsFromScript(script: string): string[] {
  return [...new Set([
    ...Array.from(script.matchAll(/__ENV\.([a-zA-Z_][a-zA-Z0-9_]*)/g), match => match[1]),
    ...Array.from(script.matchAll(/__ENV\s*\[\s*["']([a-zA-Z_][a-zA-Z0-9_]*)["']\s*\]/g), match => match[1]),
  ])];
}

export function reconcileEnvironment(current: EnvironmentEntry[], keys: readonly string[]): EnvironmentEntry[] {
  const existing = new Set(current.map(row => row.key));
  const missing = [...new Set(keys)].filter(key => !existing.has(key));
  return missing.length ? [...current, ...missing.map(key => ({ key, value: "" }))] : current;
}

export function normalizeWizardTemplate(template: K6Template, fallbackScript: string, environment: EnvironmentEntry[]) {
  const script = template.script_content || fallbackScript;
  return {
    id: template.id, name: sanitizeK8sName(template.name), script,
    parallelism: template.parallelism || wizardDefaults.parallelism,
    cpu: template.cpu_limit || wizardDefaults.cpu, memory: template.mem_limit || wizardDefaults.memory,
    image: template.runner_image || "",
    environment: reconcileEnvironment(environment, extractEnvVarsFromScript(script)),
  };
}

export function prepareWizardScript(
  script: WizardScript, context: { cluster: string; namespace: string; run: string }, thresholds: Parameters<typeof withThresholds>[1],
) {
  const source = script.mode === "combined"
    ? generateCombinedScript(script.options, context) + (script.includeSummary ? httpSummary() : "")
    : script.mode === "guided"
      ? generateGuidedScript(script.options, context, script.quickGoal === undefined ? undefined : { goalEnabled: script.quickGoal })
      : script.source;
  return withThresholds(source, thresholds);
}

export function finalWizardScript(draft: Pick<TestWizardDraft, "preparedScript" | "override">) {
  return draft.override?.value ?? draft.preparedScript;
}

export function describeS3Payloads(drafts: readonly S3PayloadDraft[]): PayloadDescriptor<S3PayloadSource>[] {
  return drafts.map(({ id, alias, bucket, key, region, versionId, latest }) => ({
    id, alias,
    source: { type: "s3", bucket, key, region, ...(latest ? { versionPolicy: "latest" } : versionId ? { versionId, versionPolicy: "pinned" } : {}) },
  }));
}

export function describeWizardPayloads(
  s3: PayloadDescriptor<S3PayloadSource>[], metadata: S3TestPayloadMetadata[] | undefined,
  inline: InlinePayloadDraft[], uploads: DatasetFile[],
): PayloadDescriptor[] {
  return [
    ...s3.map((payload): PayloadDescriptor<S3PayloadSource> => {
      const checked = metadata?.find(item => item.alias === payload.alias);
      return checked?.versionPolicy === "pinned" && checked.versionId
        ? { ...payload, source: { ...payload.source, versionId: checked.versionId, versionPolicy: "pinned" } }
        : payload;
    }),
    ...inline.map(({ id, alias, content, json }): PayloadDescriptor => ({
      id, alias, source: { type: "inline", content, encoding: "text", mediaType: json ? "application/json" : "text/plain" },
    })),
    ...uploads.flatMap(({ fileId, filename }): PayloadDescriptor[] => fileId
      ? [{ id: fileId, alias: filename, source: { type: "upload", fileId } }] : []),
  ];
}

type RunnerEnvironment = { name: string } & ({ value: string } | { valueFrom: { fieldRef: { fieldPath: string } } | { secretKeyRef: { name: string; key: string } } });

function runnerEnvironment(draft: TestWizardDraft): RunnerEnvironment[] {
  const { script, runner, execution, resourceName } = draft;
  const generated = script.mode !== "manual";
  const env: RunnerEnvironment[] = runner.environment
    .filter(({ key }) => key.trim() && (!generated || !["STRATOS_RUN_ID", "STRATOS_BEARER_TOKEN"].includes(key)))
    .map(({ key, value }) => ({ name: key, value }));
  if (generated) {
    env.push(execution.kind === "testrun" ? { name: "STRATOS_RUN_ID", value: resourceName }
      : { name: "STRATOS_RUN_ID", valueFrom: { fieldRef: { fieldPath: "metadata.labels['job-name']" } } });
  }
  if (script.mode === "guided" && script.options.auth === "bearer") {
    env.push({ name: "STRATOS_BEARER_TOKEN", valueFrom: { secretKeyRef: { name: script.options.secretName, key: script.options.secretKey } } });
  }
  return env;
}

export function reviewWizardEnvironment(draft: TestWizardDraft): WizardReview["environment"] {
  return runnerEnvironment(draft).map(({ name, ...entry }) => ({
    name,
    display: "valueFrom" in entry
      ? "secretKeyRef" in entry.valueFrom ? `${entry.valueFrom.secretKeyRef.name} / ${entry.valueFrom.secretKeyRef.key}` : draft.resourceName
      : name === "STRATOS_RUN_ID" && draft.script.mode !== "manual" ? entry.value : entry.value ? "••••••" : "—",
  }));
}

export function buildWizardWorkload(draft: TestWizardDraft, validationRunId?: string, resolvedImage?: string) {
  const { runner, execution, resourceName, script, template, payloads, datasetFiles } = draft;
  const kind = execution.kind;
  const env = runnerEnvironment(draft);
  const image = resolvedImage || runner.image;
  return {
    name: resourceName,
    scriptContent: finalWizardScript(draft),
    resource_kind: kind,
    ...(runner.useDefaultOutput && !runner.output.trim() ? { useDefaultOutput: true } : {}),
    datasetFiles,
    ...(execution.kind === "cronjob" ? { active: true, cronExpression: execution.cron } : {}),
    ...(payloads.length ? { payloadVersion: 1, payloads } : {}),
    spec: {
      parallelism: runner.parallelism,
      script: { configMap: {
        name: script.mode === "manual" ? template?.script_name || `${sanitizeK8sName(draft.name)}-script` : `cm-${resourceName}`,
        file: template?.script_file || "script.js",
      } },
      runner: {
        resources: { limits: { cpu: runner.cpu, memory: runner.memory } },
        ...(image ? { image } : {}),
        ...(runner.serviceAccount ? { serviceAccountName: runner.serviceAccount } : {}),
        ...(env.length ? { env } : {}),
      },
      ...(kind === "testrun" && runner.serviceAccount ? { starter: { serviceAccountName: runner.serviceAccount } } : {}),
      ...(runner.output.trim() ? { arguments: runner.output.trim() } : {}),
    },
    ...(validationRunId ? { validation_run_id: validationRunId } : {}),
  };
}
