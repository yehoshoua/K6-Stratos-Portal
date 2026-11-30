"use client";

import { useRef, useEffect, type ReactNode } from "react";
import Modal from "./ui/Modal";
import { usePreferences } from "./PreferencesContext";
import { getK6WorkspaceCopy } from "@/i18n/k6Workspace";
import { validateGuidedTest, type GuidedTest } from "@/utils/guidedTest";
import type { ClusterConfig } from "@/services/api";
import styles from "./K6TestWizard.module.css";

interface Props {
  value: GuidedTest;
  onChange: (value: GuidedTest) => void;
  goal: boolean;
  onGoal: (enabled: boolean) => void;
  review: boolean;
  configureDetails?: ReactNode;
  reviewDetails?: ReactNode;
  destinations: { cluster: string; namespace: string }[];
  clusters: ClusterConfig[];
  cluster: string;
  namespace: string;
  onDestination: (cluster: string, namespace: string) => void;
  loading: boolean;
  error: string;
  onReview: () => void;
  onLaunch: () => void;
  onBack: () => void;
  onClose: () => void;
  onAdvanced: () => void;
}

export default function SimpleTestSteps(props: Props) {
  const { t, lang } = usePreferences();
  const copy = getK6WorkspaceCopy(lang);
  const { value, goal, review, destinations } = props;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [review]);
  const update = <K extends keyof GuidedTest>(key: K, next: GuidedTest[K]) =>
    props.onChange({ ...value, [key]: next });
  const choice = destinations.findIndex(d => d.cluster === props.cluster && d.namespace === props.namespace);
  const secondary = "rounded-lg px-3 py-2 text-sm underline underline-offset-4";
  const invalid = !validateGuidedTest(value);
  return <Modal open onClose={props.onClose} title={copy.newTest} subtitle={review ? "2 / 2" : "1 / 2"}
    maxWidthClassName="max-w-xl" className={`${styles.wizard} ${styles.simpleWizard}`}>
    <form dir={lang === "he" ? "rtl" : "ltr"} className="space-y-5" onSubmit={e => {
      e.preventDefault();
      if (invalid || choice < 0 || props.loading) return;
      if (!review) props.onReview();
      else if (choice >= 0 && !props.loading) props.onLaunch();
    }}>
      <h3 ref={heading} tabIndex={-1} aria-current="step" className="text-xl font-semibold">{t(review ? "quickReview" : "quickPrepare")}</h3>
      {!review ? <>
        <label className="block font-medium">{t("guidedURL")}
          <input required type="url" placeholder="https://api.example.com/health" dir="ltr" value={value.url}
            aria-describedby="quick-request" onChange={e => update("url", e.target.value)} />
        </label>
        <p id="quick-request" className="text-sm">{t("quickRequest")}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {([["vus", "guidedVUs", 10000], ["durationSeconds", "guidedDuration", 3600]] as const).map(([key, label, max]) =>
            <label key={key}>{t(label)}<input type="number" required min={1} max={max} value={value[key] || ""}
              onChange={e => update(key, Number(e.target.value))} /></label>)}
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={value.auth === "bearer"}
          onChange={e => update("auth", e.target.checked ? "bearer" : "none")} />{t("quickToken")}</label>
        {value.auth === "bearer" && <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm">{t("quickSecretHint")}</legend>
          {([["secretName","guidedSecretName"],["secretKey","guidedSecretKey"]] as const).map(([key,label]) =>
            <label key={key}>{t(label)}<input required value={value[key]} onChange={e => update(key,e.target.value)} /></label>)}
        </fieldset>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={goal}
          onChange={e => { props.onGoal(e.target.checked); if (!e.target.checked) update("p95Ms",500); }} />{t("quickGoal")}</label>
        {goal && <label className="block">{t("quickGoalLimit")}<input required type="number" min={1}
          value={value.p95Ms || ""} onChange={e => update("p95Ms", Number(e.target.value))} /></label>}
        <div><button type="button" onClick={props.onAdvanced} className={secondary}>{t("quickOther")}</button>
          <p className="text-sm">{t("quickOtherHint")}</p></div>
        <label className="block">{copy.target}<select aria-label={copy.target} required value={choice < 0 ? "" : choice}
          onChange={e => { const d = destinations[Number(e.target.value)]; if (d) props.onDestination(d.cluster,d.namespace); }}>
          <option value="" disabled>{t("quickChoose")}</option>
          {destinations.map((d,i) => <option key={d.cluster+"/"+d.namespace} value={i}>
            {props.clusters.find(c => c.id === d.cluster)?.name || d.cluster} / {d.namespace}</option>)}
        </select></label>
        <p className="text-sm">{props.loading ? copy.loading : !destinations.length && !props.error ? t("quickEmpty") : t("quickOrigin")}</p>
        {props.configureDetails}
      </> : <>
        <p className="break-words rounded-xl border p-4">{t("quickRecap", { url: value.url, vus: value.vus, seconds: value.durationSeconds })}</p>
        {goal && <p>{t("quickGoalLimit")} · {value.p95Ms} ms</p>}
        {value.auth === "bearer" && <p>{t("guidedSecretName")} · {value.secretName} / {value.secretKey}</p>}
        <p>{copy.target} · {props.clusters.find(c => c.id === props.cluster)?.name || props.cluster} / {props.namespace}</p>
        {props.reviewDetails}
      </>}
      {props.error && <p role="alert">{props.error}</p>}
      {!review && value.url && invalid && <p className="text-sm">{t("guidedInvalid")}</p>}
      <footer className="flex items-center justify-between gap-3 border-t pt-4">
        <button type="button" className={secondary} onClick={review ? props.onBack : props.onClose}>{review ? copy.back : copy.cancel}</button>
        <button type="submit" disabled={invalid || choice < 0 || props.loading}
          className="rounded-xl bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">{review ? copy.launchNow : t("quickReview")}</button>
      </footer>
    </form>
  </Modal>;
}
