"use client";

import { useEffect, useState } from "react";
import { api } from "@/services/api";
import { usePreferences } from "./PreferencesContext";
import { getK6WorkspaceCopy } from "@/i18n/k6Workspace";
import { normalizeExecution, type ExecutionState } from "@/utils/k6Operations";
import Modal from "./ui/Modal";

export interface FollowRun { name: string; clusterId: string; namespace: string }
interface RunResult { p95: number | null; errors: number | null; passed: boolean | null }

export default function SimpleRunFollow({ run, onClose }: { run: FollowRun; onClose: () => void }) {
  const { t, lang } = usePreferences();
  const copy = getK6WorkspaceCopy(lang);
  const [state, setState] = useState<ExecutionState>("pending");
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      let done = false;
      try {
        const jobs = await api.getBatchWorkloads(run.clusterId, run.namespace);
        const job = jobs.find(j => j.kind === "Job" && j.metadata.name === run.name && j.metadata.namespace === run.namespace);
        if (!active) return;
        const status = job ? normalizeExecution(job, run.clusterId).state : "pending";
        setState(status);
        if (status === "succeeded" || status === "failed") {
          const pods = await api.listPods(run.clusterId, run.namespace);
          const matching = pods.filter(p => (p.labels?.["batch.kubernetes.io/job-name"] || p.labels?.["job-name"]) === run.name);
          for (const pod of matching) {
            const logs = await api.getPodLogs(run.clusterId, pod.name, run.namespace);
            const line = logs.split("\n").find(s => s.startsWith("STRATOS_HTTP_RESULT "));
            if (!line) continue;
            const summary: RunResult = JSON.parse(line.slice("STRATOS_HTTP_RESULT ".length));
            if (active) setResult(summary);
            done = true;
            break;
          }
        }
        if (active) setError("");
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : copy.loadError);
      }
      if (active && !done) timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [run, copy.loadError]);
  const labels = { pending: "quickPending", running: "quickRunning", succeeded: "quickSucceeded", failed: "quickFailed" };
  return <Modal open title={t("quickFollow")} subtitle={run.name} onClose={onClose}>
    <div className="space-y-4" dir={lang === "he" ? "rtl" : "ltr"}>
      <p role="status">{state === "unknown" ? copy.unknown : t(labels[state])}</p>
      {error && <p role="alert">{error}</p>}
      {result ? <dl className="grid grid-cols-2 gap-3">
        <dt>{t("quickMeasured")}</dt><dd>{result.p95 == null ? "—" : result.p95.toLocaleString(lang, { maximumFractionDigits: 2 }) + " ms"}</dd>
        <dt>{t("quickErrors")}</dt><dd>{result.errors ?? "—"}</dd>
        {result.passed != null && <><dt>{t("quickCriterion")}</dt><dd>{t(result.passed ? "quickPassed" : "quickMissed")}</dd></>}
      </dl> : <p>{t(state === "succeeded" || state === "failed" ? "quickNoReport" : "quickWait")}</p>}
      <button className="rounded-lg border px-4 py-2" onClick={onClose}>{copy.close}</button>
    </div>
  </Modal>;
}
