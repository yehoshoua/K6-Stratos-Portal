"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GitCompareArrows } from "lucide-react";
import Modal from "@/components/ui/Modal";
import type { Language } from "@/components/PreferencesContext";
import { getExecutionHistoryCopy } from "@/i18n/executionHistory";
import { getK6WorkspaceCopy } from "@/i18n/k6Workspace";
import {
  api,
  type ExecutionComparison,
  type ExecutionHistoryItem,
  type ExecutionSignal,
} from "@/services/api";

const verdictStyle = {
  pass: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
  regression: "border-red-500/25 bg-red-500/10 text-red-300",
  inconclusive: "border-amber-500/25 bg-amber-500/10 text-amber-300",
  missing: "border-slate-700 bg-slate-800 text-slate-300",
};

const statusStyle: Record<ExecutionHistoryItem["status"], string> = {
  pending: verdictStyle.inconclusive,
  running: "border-purple-500/25 bg-purple-500/10 text-purple-300",
  succeeded: verdictStyle.pass,
  failed: verdictStyle.regression,
  stopped: verdictStyle.missing,
  removed: verdictStyle.missing,
  unknown: verdictStyle.missing,
};

const secondaryButton =
  "rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-50";
const cell = "px-4 py-3";

function Badge({ style, children }: { style: string; children: string }) {
  return <span className={`inline-block rounded-full border px-2 py-1 text-xs font-medium ${style}`}>{children}</span>;
}

function dateLabel(ms: number, language: Language) {
  return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(ms);
}

function metricValue(metric: ExecutionSignal["metric"], value: number | null, language: Language) {
  if (value === null) return "—";
  if (metric === "error_rate") {
    return new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 2 }).format(value);
  }
  const unit = metric === "p95" ? "ms" : "req/s";
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(value)} ${unit}`;
}

function changeLabel(value: number | null, unit: ExecutionSignal["unit"], language: Language) {
  if (value === null) return "—";
  if (unit === "percent") {
    return new Intl.NumberFormat(language, {
      style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 2,
    }).format(value / 100);
  }
  return `${new Intl.NumberFormat(language, { signDisplay: "exceptZero", maximumFractionDigits: 2 }).format(value)} ${language === "fr" ? "pt" : "pp"}`;
}

function ComparisonResults({ result, language }: { result: ExecutionComparison; language: Language }) {
  const copy = getExecutionHistoryCopy(language);
  return (
    <div className="mt-5 space-y-3">
      <div role="status" className="space-y-2">
        <h4 className="text-sm font-semibold text-white">{copy.comparison}</h4>
        <Badge style={verdictStyle[result.verdict]}>{copy[result.verdict]}</Badge>
        {result.reason && <p className="text-sm text-slate-400">{copy[result.reason]}</p>}
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="w-full whitespace-nowrap text-start text-xs">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              {[copy.metric, copy.baseline, copy.candidate, copy.delta, copy.tolerance, copy.verdict].map((heading) => (
                <th scope="col" key={heading} className={`${cell} text-start`}>{heading}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800 text-slate-300">
            {result.signals.map((signal) => (
              <tr key={signal.metric}>
                <th scope="row" className={`${cell} text-start font-medium text-white`}>{copy[signal.metric]}</th>
                <td className={cell}>{metricValue(signal.metric, signal.baseline, language)}</td>
                <td className={cell}>{metricValue(signal.metric, signal.candidate, language)}</td>
                <td className={cell}>{changeLabel(signal.delta, signal.unit, language)}</td>
                <td className={cell}>{changeLabel(signal.metric === "throughput" ? -signal.tolerance : signal.tolerance, signal.unit, language)}</td>
                <td className={cell}><Badge style={verdictStyle[signal.verdict]}>{copy[signal.verdict]}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-400">{copy.throughputHint}</p>
    </div>
  );
}

function ComparisonDialog({
  candidate, language, onClose,
}: {
  candidate: ExecutionHistoryItem;
  language: Language;
  onClose: () => void;
}) {
  const copy = getExecutionHistoryCopy(language);
  const workspaceCopy = getK6WorkspaceCopy(language);
  const [baselines, setBaselines] = useState<ExecutionHistoryItem[]>([]);
  const [cursor, setCursor] = useState("");
  const [baseline, setBaseline] = useState("");
  const [result, setResult] = useState<ExecutionComparison | null>(null);
  const [loading, setLoading] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [baselineError, setBaselineError] = useState(false);
  const [comparisonError, setComparisonError] = useState(false);
  const lifetime = useRef<AbortController | null>(null);

  const loadBaselines = useCallback(async (before: string, signal: AbortSignal) => {
    setLoading(true);
    setBaselineError(false);
    try {
      const data = await api.getExecutionHistory({
        cluster_id: candidate.cluster_id, namespace: candidate.namespace, before,
      }, signal);
      if (signal.aborted) return;
      const compatible = data.runs.filter((run) =>
        run.id !== candidate.id && run.status === "succeeded" && run.kind === candidate.kind &&
        run.parallelism === candidate.parallelism && run.runner_image === candidate.runner_image,
      );
      setBaselines((current) => before ? [...current, ...compatible] : compatible);
      setCursor(data.next);
    } catch {
      if (!signal.aborted) setBaselineError(true);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [candidate]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    // Run after the initial render so the dialog can open immediately.
    const timer = window.setTimeout(() => void loadBaselines("", controller.signal), 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadBaselines]);

  async function compare() {
    const signal = lifetime.current?.signal;
    if (!baseline || !signal || comparing) return;
    setComparing(true);
    setResult(null);
    setComparisonError(false);
    try {
      const data = await api.compareExecutions(candidate.id, baseline, signal);
      if (!signal.aborted) setResult(data);
    } catch {
      if (!signal.aborted) setComparisonError(true);
    } finally {
      if (!signal.aborted) setComparing(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={copy.compare} subtitle={candidate.name} maxWidthClassName="max-w-5xl">
      <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); void compare(); }}>
        <p id="execution-baseline-hint" className="text-sm text-slate-400">{copy.baselineHint}</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 grow space-y-1 text-sm text-slate-300">
            <span>{copy.baseline}</span>
            <select
              className="block w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              value={baseline}
              disabled={comparing || !baselines.length}
              aria-describedby="execution-baseline-hint"
              onChange={(event) => {
                setBaseline(event.target.value);
                setResult(null);
                setComparisonError(false);
              }}
            >
              <option value="">{copy.chooseBaseline}</option>
              {baselines.map((run) => (
                <option key={run.id} value={run.id}>
                  {run.name} · {dateLabel(run.created_ms, language)}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={!baseline || comparing} className="rounded-xl bg-purple-600 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-500 disabled:opacity-50">
            {comparing ? workspaceCopy.loading : copy.runComparison}
          </button>
        </div>
        {loading && <p role="status" className="text-xs text-slate-400">{workspaceCopy.loading}</p>}
        {baselineError && <p role="alert" className="text-xs text-red-300">{copy.loadError}</p>}
        {!baselines.length && !loading && !baselineError && <p className="text-sm text-slate-400">{copy.noBaseline}</p>}
        {(cursor || baselineError) && (
          <button type="button" className={secondaryButton} disabled={loading} onClick={() => {
            if (lifetime.current) void loadBaselines(cursor, lifetime.current.signal);
          }}>
            {baselineError ? workspaceCopy.refresh : copy.loadMore}
          </button>
        )}
      </form>
      {comparisonError && <p role="alert" className="mt-4 text-sm text-red-300">{copy.compareError}</p>}
      {result && <ComparisonResults result={result} language={language} />}
    </Modal>
  );
}

export default function ExecutionHistory({
  language, clusterName,
}: {
  language: Language;
  clusterName: (id: string) => string;
}) {
  const copy = getExecutionHistoryCopy(language);
  const workspaceCopy = getK6WorkspaceCopy(language);
  const { statuses } = copy;
  const [runs, setRuns] = useState<ExecutionHistoryItem[]>([]);
  const [cursor, setCursor] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [candidate, setCandidate] = useState<ExecutionHistoryItem | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const closeComparison = useCallback(() => setCandidate(null), []);

  const loadRuns = useCallback(async (before: string, signal: AbortSignal) => {
    setLoading(true);
    setError(false);
    try {
      const data = await api.getExecutionHistory({ before }, signal);
      if (signal.aborted) return;
      setRuns((current) => before ? [...current, ...data.runs] : data.runs);
      setCursor(data.next);
    } catch {
      if (!signal.aborted) setError(true);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const timer = window.setTimeout(() => void loadRuns("", controller.signal), 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadRuns]);

  return (
    <section aria-label={copy.history} className="space-y-3">
      {loading && <p role="status" className="text-sm text-slate-400">{workspaceCopy.loading}</p>}
      {error && <p role="alert" className="text-sm text-red-300">{copy.loadError}</p>}
      {!runs.length && !loading && !error && <p className="rounded-xl border border-slate-800 p-6 text-center text-sm text-slate-400">{copy.empty}</p>}
      {!!runs.length && (
        <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/20">
          <table className="w-full text-xs">
            <thead className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                {[workspaceCopy.test, workspaceCopy.target, workspaceCopy.status, workspaceCopy.trigger, workspaceCopy.created, workspaceCopy.actions].map((heading) => (
                  <th scope="col" className={`${cell} text-start`} key={heading}>{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-slate-300">
              {runs.map((run) => (
                <tr key={run.id}>
                  <th scope="row" className={`${cell} text-start`}>
                    <span className="block font-semibold text-white">{run.name}</span>
                    <span className="font-normal text-slate-400">{run.kind}</span>
                  </th>
                  <td className={cell}>{clusterName(run.cluster_id)} / {run.namespace}</td>
                  <td className={cell}><Badge style={statusStyle[run.status]}>{statuses[run.status]}</Badge></td>
                  <td className={cell}>{workspaceCopy[run.trigger]}</td>
                  <td className={`${cell} whitespace-nowrap`}>{dateLabel(run.created_ms, language)}</td>
                  <td className={cell}>
                    {(run.status === "succeeded" || run.status === "failed") && (
                      <button type="button" className={`${secondaryButton} inline-flex items-center gap-2`} onClick={() => setCandidate(run)}>
                        <GitCompareArrows className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {copy.compare}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(cursor || error) && (
        <button type="button" className={secondaryButton} disabled={loading} onClick={() => {
          if (lifetime.current) void loadRuns(cursor, lifetime.current.signal);
        }}>
          {error ? workspaceCopy.refresh : copy.loadMore}
        </button>
      )}
      {candidate && <ComparisonDialog candidate={candidate} language={language} onClose={closeComparison} />}
    </section>
  );
}
