import { describe, expect, it } from "vitest";
import { defaultCombinedTest } from "./combinedTest";
import { defaultGuidedTest } from "./guidedTest";
import {
  buildWizardWorkload, describeS3Payloads, describeWizardPayloads, emptyRunDefaults,
  normalizeRunDefaults, normalizeWizardTemplate, prepareWizardScript, reviewWizardEnvironment,
  type TestWizardDraft, type WizardScript,
} from "./testWizardDraft";
import type { K6Template } from "@/services/api";

const context = { cluster: "staging", namespace: "qa", run: "orders-test" };
const manual: WizardScript = { mode: "manual", source: "export default function () {}" };
const runner = { image: "runner:k6", cpu: "500m", memory: "512Mi", parallelism: 1, serviceAccount: "reader", environment: [{ key: "TOKEN", value: "example" }], output: "  --quiet  " };

function draft(script: WizardScript = manual, execution: TestWizardDraft["execution"] = { kind: "job" }): TestWizardDraft {
  return {
    name: "Orders Test", resourceName: context.run, script, preparedScript: prepareWizardScript(script, context, []),
    override: null, runner, execution, datasetFiles: ["legacy.csv"], payloads: [],
  };
}

describe("test wizard workload normalization", () => {
  it("applies server flags and reconciles template environment variables without overwriting defaults", () => {
    const defaults = normalizeRunDefaults({
      ...emptyRunDefaults, use_image: true, image_url: "default:k6", output_args: "--ignored",
      env_vars: [{ key: "TARGET", value: "example.test" }],
    });
    expect(defaults).toMatchObject({ image: "default:k6", output: "" });
    const template: K6Template = {
      id: "test-template", name: " Orders Test ", script_name: "orders-script", script_file: "orders.js",
      template_type: "job", created_at: "",
      script_content: 'const host = __ENV.TARGET; const tenant = __ENV["TENANT"];',
      parallelism: 0, cpu_limit: "", mem_limit: "", runner_image: "",
    };
    expect(normalizeWizardTemplate(template, manual.source, defaults.environment)).toMatchObject({
      name: "orders-test", parallelism: 1, cpu: "500m", memory: "512Mi",
      environment: [{ key: "TARGET", value: "example.test" }, { key: "TENANT", value: "" }],
    });
    expect(defaults.environment).toHaveLength(1);
  });

  it("preserves manual ConfigMap metadata and legacy datasets in Jobs", () => {
    const request = buildWizardWorkload({ ...draft(), template: { script_name: "orders-script", script_file: "orders.js" } }, "validation-id", "resolved:k6");
    expect(request).toMatchObject({
      scriptContent: manual.source, resource_kind: "job", datasetFiles: ["legacy.csv"], validation_run_id: "validation-id",
      spec: { script: { configMap: { name: "orders-script", file: "orders.js" } }, runner: { image: "resolved:k6", env: [{ name: "TOKEN", value: "example" }] }, arguments: "--quiet" },
    });
    expect(request.spec).not.toHaveProperty("starter");
    expect(request).not.toHaveProperty("payloadVersion");
  });

  it("generates guided TestRuns with telemetry, starter identity and a secret reference", () => {
    const guided = draft({
      mode: "guided", options: { ...defaultGuidedTest, url: "https://example.test", auth: "bearer", secretName: "auth", secretKey: "token" },
    }, { kind: "testrun" });
    const request = buildWizardWorkload(guided);
    expect(request.scriptContent).toContain("https://example.test");
    expect(request.spec).toMatchObject({
      starter: { serviceAccountName: "reader" }, script: { configMap: { name: "cm-orders-test" } },
      runner: { env: expect.arrayContaining([
        { name: "STRATOS_RUN_ID", value: "orders-test" },
        { name: "STRATOS_BEARER_TOKEN", valueFrom: { secretKeyRef: { name: "auth", key: "token" } } },
      ]) },
    });
    expect(reviewWizardEnvironment(guided)).toEqual([
      { name: "TOKEN", display: "••••••" }, { name: "STRATOS_RUN_ID", display: "orders-test" },
      { name: "STRATOS_BEARER_TOKEN", display: "auth / token" },
    ]);
  });

  it("schedules combined workloads and keeps an edited script after regenerating its baseline", () => {
    const combined = draft({ mode: "combined", options: { ...defaultCombinedTest, url: "https://example.test" }, includeSummary: false },
      { kind: "cronjob", cron: "0 9 * * 1" });
    expect(combined.preparedScript).toContain("https://example.test");
    const override = { value: "// keep my changes\n", baseline: combined.preparedScript };
    const request = buildWizardWorkload({ ...combined, preparedScript: "new baseline", override });
    expect(request).toMatchObject({ scriptContent: override.value, resource_kind: "cronjob", active: true, cronExpression: "0 9 * * 1",
      spec: { runner: { env: expect.arrayContaining([{ name: "STRATOS_RUN_ID", valueFrom: { fieldRef: { fieldPath: "metadata.labels['job-name']" } } }]) } } });
  });

  it("uses checked S3 versions and preserves inline and opaque upload descriptors", () => {
    const s3 = describeS3Payloads([{ id: "orders", alias: "orders.json", bucket: "fixtures", key: "orders.json", region: "eu-west-1", versionId: "", latest: false }]);
    const payloads = describeWizardPayloads(s3, [{ alias: "orders.json", mountPath: "/payloads/orders.json", size: 2, versionPolicy: "pinned", versionId: "v2" }],
      [{ id: "inline", alias: "test.json", content: "{}", json: true, preview: true }],
      [{ filename: "fixture.csv", fileId: "file-id", size_bytes: 4 }]);
    expect(buildWizardWorkload({ ...draft(), payloads })).toMatchObject({ payloadVersion: 1, payloads: [
      { source: { type: "s3", versionId: "v2", versionPolicy: "pinned" } },
      { source: { type: "inline", content: "{}", mediaType: "application/json" } },
      { source: { type: "upload", fileId: "file-id" } },
    ] });
  });
});
