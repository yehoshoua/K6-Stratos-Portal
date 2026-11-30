"use client";

import { useId, type ReactNode } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Box,
  CheckCircle2,
  Loader2,
  Network,
  RefreshCw,
  Server,
  Unplug,
  WifiOff,
  X,
} from "lucide-react";
import { usePreferences } from "./PreferencesContext";
import { LoadStageGraph, type StageOverlayMarker } from "./K6StagesVisualEditor";
import {
  hasChaos,
  stageSeconds,
  type CombinedAction,
  type CombinedTest,
  type FaultSettings,
} from "@/utils/combinedTest";
import type { usePodLabels } from "./usePodLabels";
import styles from "./K6TestWizard.module.css";

export const actionLabels = {
  http: "wizardLoad",
  pod_kill: "wizardKill",
  network_latency: "wizardLatency",
  network_error: "wizardErrors",
  request_loss: "wizardLoss",
  network_outage: "wizardOutage",
} as const;

const actionDetails = {
  http: { icon: Activity, description: "combinedHttp", kind: "load" as const },
  pod_kill: { icon: Unplug, description: "combinedKill", kind: "chaos" as const },
  network_latency: { icon: Network, description: "combinedLatency", kind: "chaos" as const },
  network_error: { icon: AlertTriangle, description: "combinedErrorsHint", kind: "chaos" as const },
  request_loss: { icon: WifiOff, description: "wizardSimulated", kind: "chaos" as const },
  network_outage: { icon: WifiOff, description: "combinedOutageHint", kind: "chaos" as const },
} as const;

const chaosActions: Array<Exclude<CombinedAction, "http">> = [
  "pod_kill",
  "network_latency",
  "network_error",
  "request_loss",
  "network_outage",
];

const allActions: CombinedAction[] = ["http", ...chaosActions];

type Discovery = ReturnType<typeof usePodLabels>;

interface Props {
  value: CombinedTest;
  onChange: (value: CombinedTest) => void;
  namespace: string;
  discovery: Discovery;
  destination?: ReactNode;
}

function isValidUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return ["http:", "https:"].includes(u.protocol) && !u.username && !u.password;
  } catch {
    return false;
  }
}

export default function CombinedTestForm({
  value,
  onChange,
  namespace,
  discovery,
  destination,
}: Props) {
  const { t } = usePreferences();
  const id = useId();
  const update = (patch: Partial<CombinedTest>) => onChange({ ...value, ...patch });
  const { inventory, loading: podsLoading, refresh } = discovery;
  const chaos = hasChaos(value);
  const httpSelected = value.actions.includes("http");
  const selectedChaos = chaosActions.filter(action => value.actions.includes(action));

  const primaryKeys = inventory?.primaryKeys ?? [];
  const otherKeys = inventory?.otherKeys ?? [];
  const allKeys = [...primaryKeys, ...otherKeys];
  const quickTargets = inventory?.quickTargets ?? [];

  const toggleAction = (action: CombinedAction) => {
    const selected = value.actions.includes(action);
    update({
      actions: selected
        ? value.actions.filter(item => item !== action)
        : [...value.actions, action],
    });
  };

  const getFaultState = (action: Exclude<CombinedAction, "http">) => {
    const fault = { ...value, ...value.faults?.[action] };
    const key = allKeys.includes(fault.labelKey) ? fault.labelKey : "";
    const valuesMap = inventory?.labels.get(key);
    const matchingCount = key ? valuesMap?.get(fault.labelValue) : undefined;
    const matchingPods = key && matchingCount ? inventory?.podsByLabel.get(key)?.get(fault.labelValue) ?? [] : [];
    const discoveredPorts = Array.from(
      new Set(
        matchingPods
          .flatMap(pod => pod.ports)
          .filter(p => Number.isInteger(p) && p >= 1 && p <= 65535 && p !== 8000),
      ),
    ).sort((a, b) => a - b);

    const timingOutOfBounds =
      httpSelected &&
      (action === "pod_kill"
        ? fault.killStart >= value.duration
        : fault.latencyStart + fault.latencyDuration > value.duration);
    const countExceeded =
      action === "pod_kill" && matchingCount != null && fault.podCount > matchingCount;
    const portReserved = action !== "pod_kill" && fault.port === 8000;
    const ready = Boolean(matchingCount && matchingCount > 0 && !timingOutOfBounds && !countExceeded && !portReserved);

    return {
      fault,
      key,
      valuesMap,
      matchingCount,
      matchingPods,
      discoveredPorts,
      timingOutOfBounds,
      countExceeded,
      portReserved,
      ready,
    };
  };

  const graphMarkers: StageOverlayMarker[] = httpSelected
    ? selectedChaos.map(action => {
        const { fault, timingOutOfBounds } = getFaultState(action);
        if (action === "pod_kill") {
          return {
            id: action,
            label: t(actionLabels[action]),
            startSec: Number.isFinite(fault.killStart) ? fault.killStart : 0,
            outOfBounds: timingOutOfBounds,
          };
        }
        const startSec = Number.isFinite(fault.latencyStart) ? fault.latencyStart : 0;
        const durationSec = Number.isFinite(fault.latencyDuration) ? fault.latencyDuration : 0;
        return {
          id: action,
          label: t(actionLabels[action]),
          startSec,
          endSec: startSec + Math.max(1, durationSec),
          outOfBounds: timingOutOfBounds,
        };
      })
    : [];

  const httpReady = httpSelected && isValidUrl(value.url) && value.duration > 0 && value.vus >= 1;

  const eksStatusKind: "idle" | "loading" | "error" | "empty" | "ready" = !namespace
    ? "idle"
    : podsLoading || !inventory
      ? "loading"
      : inventory.failed
        ? "error"
        : !inventory.labels.size
          ? "empty"
          : "ready";

  const eksStatusText =
    eksStatusKind === "idle"
      ? t("combinedChooseTarget")
      : eksStatusKind === "loading"
        ? t("podLabelLoading")
        : eksStatusKind === "error"
          ? t("podLabelError")
          : eksStatusKind === "empty"
            ? t("podLabelEmpty")
            : t("combinedEksPodsFound", { count: inventory?.totalPods ?? 0, namespace });

  return (
    <div className={styles.composer}>
      {/* Step 1: Target Cluster & Namespace + Live EKS Status */}
      {destination && (
        <section className={styles.sectionBlock} aria-label={t("combinedDestination")}>
          <div className={styles.sectionTitleRow}>
            <span className={styles.stepPill}>1</span>
            <h5 className={styles.sectionTitle}>{t("combinedStepTarget")}</h5>
            {namespace && (
              <div className={styles.eksBadgeGroup}>
                <span className={styles.statusBadge} data-tone={eksStatusKind} role="status">
                  {eksStatusKind === "loading" && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                  {eksStatusKind === "ready" && <CheckCircle2 size={13} aria-hidden="true" />}
                  {(eksStatusKind === "empty" || eksStatusKind === "error") && <AlertCircle size={13} aria-hidden="true" />}
                  <span>{eksStatusText}</span>
                </span>
                <button
                  type="button"
                  className={styles.refreshBtn}
                  onClick={refresh}
                  disabled={podsLoading}
                  aria-label={t("podLabelRefresh")}
                >
                  <RefreshCw size={13} className={podsLoading ? "animate-spin" : undefined} aria-hidden="true" />
                  <span>{t("podLabelRefresh")}</span>
                </button>
              </div>
            )}
          </div>
          {destination}
        </section>
      )}

      {/* Step 2: Graphical Action Selector */}
      <fieldset className={styles.actionChoices}>
        <legend className={styles.legendRow}>
          <span className={styles.stepPill}>2</span>
          <span>{t("combinedChooseActions")}</span>
          <span className={styles.countChip}>
            {t("combinedSelectedCount", { count: value.actions.length })}
          </span>
        </legend>

        <div className={styles.actionGrid}>
          {allActions.map(action => {
            const { icon: Icon, description, kind } = actionDetails[action];
            const selected = value.actions.includes(action);
            const actionReady =
              action === "http" ? httpReady : selected ? getFaultState(action).ready : false;
            return (
              <label
                key={action}
                className={styles.actionCard}
                data-selected={selected}
                data-kind={kind}
              >
                <span className={styles.actionIconBox} data-kind={kind} data-selected={selected}>
                  <Icon size={18} aria-hidden="true" />
                </span>
                <span className={styles.actionCopy}>
                  <span className={styles.actionTopLine}>
                    <strong>{t(actionLabels[action])}</strong>
                    {selected && (
                      <span
                        className={styles.miniBadge}
                        data-tone={actionReady ? "ready" : "pending"}
                      >
                        {actionReady ? t("combinedStatusReady") : t("combinedStatusSetup")}
                      </span>
                    )}
                  </span>
                  <small id={id + action + "-description"}>{t(description)}</small>
                </span>
                <input
                  type="checkbox"
                  checked={selected}
                  aria-label={t(actionLabels[action])}
                  aria-describedby={id + action + "-description"}
                  onChange={() => toggleAction(action)}
                />
              </label>
            );
          })}
        </div>
      </fieldset>

      {/* Step 3: Load Test Graphical Window */}
      {httpSelected && (
        <fieldset className={styles.panel} data-accent="load">
          <legend className={styles.panelLegend}>
            <Activity size={16} aria-hidden="true" />
            <span>{t("wizardLoad")}</span>
          </legend>
          <div className={styles.panelHeaderBar}>
            <span className={styles.panelSubtitle}>{t("combinedLoadGraphHint")}</span>
            <div className={styles.panelHeaderActions}>
              <span className={styles.miniBadge} data-tone={httpReady ? "ready" : "pending"}>
                {httpReady ? t("combinedStatusReady") : t("combinedEnterUrl")}
              </span>
              {value.actions.length > 1 && (
                <button
                  type="button"
                  className={styles.removePanelBtn}
                  onClick={() => toggleAction("http")}
                  aria-label={`${t("delete")} ${t("wizardLoad")}`}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className={styles.loadPanelStack}>
            <div className={styles.urlRow}>
              <label className={styles.field}>
                <span>{t("guidedURL")}</span>
                <input
                  type="url"
                  dir="ltr"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby={id + "-http-hint"}
                  placeholder="https://api.example.com/health"
                  value={value.url}
                  onChange={e => update({ url: e.target.value })}
                />
              </label>
              <p id={id + "-http-hint"} className={styles.fieldHint}>
                {t("quickRequest")}
              </p>
            </div>

            <LoadStageGraph
              stages={value.stages ?? [{ duration: value.duration + "s", target: value.vus }]}
              showStageList
              showPresets
              markers={graphMarkers}
              onMarkerChange={(actionId, next) => {
                const chaosAction = actionId as Exclude<CombinedAction, "http">;
                const patch: Partial<FaultSettings> =
                  chaosAction === "pod_kill"
                    ? { killStart: next.startSec }
                    : {
                        latencyStart: next.startSec,
                        ...(next.durationSec != null ? { latencyDuration: next.durationSec } : {}),
                      };
                update({
                  faults: {
                    ...value.faults,
                    [chaosAction]: { ...value.faults?.[chaosAction], ...patch },
                  },
                });
              }}
              onChange={stages =>
                update({
                  stages,
                  duration: stages.reduce((total, stage) => total + stageSeconds(stage), 0),
                  vus: Math.max(1, ...stages.map(stage => stage.target)),
                })
              }
            />
          </div>
        </fieldset>
      )}

      {/* Step 4: Bottom Section — Dedicated Card Per Checked Chaos Action with EKS Pod Discovery */}
      {chaos && (
        <section className={styles.checkedBottomSection} aria-labelledby={id + "-chaos-heading"}>
          <div className={styles.sectionTitleRow}>
            <span className={styles.stepPill}>{httpSelected ? "3" : "3"}</span>
            <h5 id={id + "-chaos-heading"} className={styles.sectionTitle}>
              {t("combinedCheckedActionsTitle")}
            </h5>
            <span className={styles.countChip}>
              {t("combinedSelectedCount", { count: selectedChaos.length })}
            </span>
            {!destination && (
              <div className={styles.eksBadgeGroup}>
                <span className={styles.statusBadge} data-tone={eksStatusKind} role="status">
                  {eksStatusKind === "loading" && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                  {eksStatusKind === "ready" && <CheckCircle2 size={13} aria-hidden="true" />}
                  {(eksStatusKind === "empty" || eksStatusKind === "error") && <AlertCircle size={13} aria-hidden="true" />}
                  <span>{eksStatusText}</span>
                </span>
                {namespace && (
                  <button
                    type="button"
                    className={styles.refreshBtn}
                    onClick={refresh}
                    disabled={podsLoading}
                  >
                    <RefreshCw size={13} className={podsLoading ? "animate-spin" : undefined} aria-hidden="true" />
                    <span>{t("podLabelRefresh")}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {!destination && (
            <p className={styles.fieldHint}>{t("combinedLabelsHint")}</p>
          )}

          <div className={styles.chaosCardsList}>
            {selectedChaos.map(action => {
              const {
                fault,
                key,
                valuesMap,
                matchingCount,
                matchingPods,
                discoveredPorts,
                timingOutOfBounds,
                countExceeded,
                portReserved,
                ready,
              } = getFaultState(action);

              const patch = (change: Partial<FaultSettings>) =>
                update({
                  faults: {
                    ...value.faults,
                    [action]: { ...value.faults?.[action], ...change },
                  },
                });

              const selectTarget = (targetKey: string, targetValue: string, ports?: number[]) => {
                const nextPatch: Partial<FaultSettings> = {
                  labelKey: targetKey,
                  labelValue: targetValue,
                };
                if (action !== "pod_kill" && ports && ports.length === 1) {
                  nextPatch.port = ports[0];
                }
                patch(nextPatch);
              };

              const countId = id + action + "-count";
              const Icon = actionDetails[action].icon;

              const numberField = (
                fieldKey: Exclude<keyof FaultSettings, "labelKey" | "labelValue">,
                label: string,
                min = 1,
                max = 86400,
              ) => (
                <label className={styles.field}>
                  <span>{label}</span>
                  <input
                    type="number"
                    min={min}
                    max={max}
                    value={Number.isFinite(fault[fieldKey]) ? fault[fieldKey] : ""}
                    aria-invalid={
                      (fieldKey === "podCount" && countExceeded) ||
                      (fieldKey === "port" && portReserved) ||
                      undefined
                    }
                    aria-describedby={
                      fieldKey === "podCount" && countExceeded ? countId + "-limit" : undefined
                    }
                    onChange={e => patch({ [fieldKey]: e.target.valueAsNumber })}
                  />
                </label>
              );

              const sortedValues = [...(valuesMap?.entries() ?? [])].sort(
                (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
              );

              return (
                <fieldset className={styles.panel} data-accent="chaos" key={action}>
                  <legend className={styles.panelLegend}>
                    <Icon size={16} aria-hidden="true" />
                    <span>{t(actionLabels[action])}</span>
                  </legend>

                  <div className={styles.panelHeaderBar}>
                    <span className={styles.panelSubtitle}>{t(actionDetails[action].description)}</span>
                    <div className={styles.panelHeaderActions}>
                      <span className={styles.miniBadge} data-tone={ready ? "ready" : "pending"}>
                        {ready
                          ? t("combinedStatusReady")
                          : timingOutOfBounds
                            ? t("combinedStatusTiming")
                            : t("combinedStatusTarget")}
                      </span>
                      <button
                        type="button"
                        className={styles.removePanelBtn}
                        onClick={() => toggleAction(action)}
                        aria-label={`${t("delete")} ${t(actionLabels[action])}`}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* EKS Pod Label & Value Picker */}
                  <div className={styles.faultTarget}>
                    <div className={styles.targetSubheader}>
                      <Server size={14} aria-hidden="true" />
                      <span>{t("combinedEksTargetTitle")}</span>
                    </div>

                    {quickTargets.length > 0 && (
                      <div className={styles.quickTargetRow} role="group" aria-label={t("combinedQuickTargets")}>
                        <span className={styles.quickTargetLabel}>{t("combinedQuickTargets")}:</span>
                        {quickTargets.map(target => {
                          const isChosen = key === target.key && fault.labelValue === target.value;
                          return (
                            <button
                              key={`${target.key}=${target.value}`}
                              type="button"
                              className={styles.quickTargetChip}
                              data-active={isChosen}
                              aria-pressed={isChosen}
                              onClick={() => selectTarget(target.key, target.value, target.ports)}
                            >
                              <Box size={12} aria-hidden="true" />
                              <span>
                                {target.key}={target.value}
                              </span>
                              <span className={styles.chipCount}>{target.count}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className={styles.fields}>
                      <label className={styles.field}>
                        <span>{t("combinedLabelKey")}</span>
                        <select
                          value={key}
                          disabled={!allKeys.length}
                          onChange={e => patch({ labelKey: e.target.value, labelValue: "" })}
                        >
                          <option value="" disabled>
                            {!namespace
                              ? t("combinedChooseTarget")
                              : podsLoading
                                ? t("podLabelLoading")
                                : allKeys.length
                                  ? t("combinedPickKey")
                                  : t("podLabelEmpty")}
                          </option>
                          {primaryKeys.length > 0 && otherKeys.length > 0 ? (
                            <>
                              <optgroup label={t("combinedRecommendedLabels")}>
                                {primaryKeys.map(k => (
                                  <option key={k} value={k}>
                                    {k}
                                  </option>
                                ))}
                              </optgroup>
                              <optgroup label={t("combinedOtherLabels")}>
                                {otherKeys.map(k => (
                                  <option key={k} value={k}>
                                    {k}
                                  </option>
                                ))}
                              </optgroup>
                            </>
                          ) : (
                            allKeys.map(k => (
                              <option key={k} value={k}>
                                {k}
                              </option>
                            ))
                          )}
                        </select>
                      </label>

                      <label className={styles.field}>
                        <span>{t("combinedLabelValue")}</span>
                        <select
                          value={matchingCount ? fault.labelValue : ""}
                          disabled={!valuesMap?.size}
                          aria-describedby={matchingCount ? countId : undefined}
                          onChange={e => {
                            const nextVal = e.target.value;
                            const nextPods = inventory?.podsByLabel.get(key)?.get(nextVal) ?? [];
                            const nextPorts = Array.from(
                              new Set(
                                nextPods
                                  .flatMap(p => p.ports)
                                  .filter(p => Number.isInteger(p) && p >= 1 && p <= 65535 && p !== 8000),
                              ),
                            );
                            selectTarget(key, nextVal, nextPorts);
                          }}
                        >
                          <option value="" disabled>
                            {t("combinedPickValue")}
                          </option>
                          {sortedValues.map(([v, count]) => (
                            <option key={v} value={v}>
                              {v} ({count})
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {matchingCount != null && matchingCount > 0 && (
                      <div className={styles.matchedPodsBar} id={countId} role="status">
                        <span className={styles.matchedPodsSummary}>
                          <CheckCircle2 size={14} aria-hidden="true" />
                          {t("combinedPodMatches", { count: matchingCount })}
                        </span>
                        <div className={styles.podChipList}>
                          {matchingPods.slice(0, 3).map(pod => (
                            <span key={pod.name} className={styles.podChip}>
                              {pod.name}
                            </span>
                          ))}
                          {matchingPods.length > 3 && (
                            <span className={styles.podChip}>+{matchingPods.length - 3}</span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Fault-Specific Parameters */}
                  <div className={styles.paramGrid}>
                    {action === "pod_kill" ? (
                      <>
                        {numberField("killStart", t("combinedStart"), 0)}
                        {numberField(
                          "podCount",
                          t("combinedPodCount"),
                          1,
                          Math.min(matchingCount ?? 1000, 1000),
                        )}
                      </>
                    ) : (
                      <>
                        {numberField("latencyStart", t("combinedStart"), 0)}
                        {numberField("latencyDuration", t("combinedDuration"), 1)}
                        <div className={styles.portFieldWrap}>
                          {numberField("port", t("combinedPort"), 1, 65535)}
                          {discoveredPorts.length > 0 && (
                            <div className={styles.portChipRow}>
                              <span className={styles.portChipLabel}>{t("combinedEksPorts")}:</span>
                              {discoveredPorts.map(port => (
                                <button
                                  key={port}
                                  type="button"
                                  className={styles.portChip}
                                  data-active={fault.port === port}
                                  onClick={() => patch({ port })}
                                >
                                  :{port}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        {action === "network_latency" ? (
                          numberField("latencyMs", t("combinedDelay"), 1, 60000)
                        ) : (
                          <>
                            {numberField("errorCode", t("faultCode"), 400, 599)}
                            {action !== "network_outage" &&
                              numberField("errorRate", t("faultRate"), 1, 100)}
                          </>
                        )}
                      </>
                    )}
                  </div>

                  {countExceeded && (
                    <p id={countId + "-limit"} className={styles.inlineWarning} role="status">
                      {t("combinedPodLimit", { count: matchingCount ?? 0 })}
                    </p>
                  )}
                  {timingOutOfBounds && (
                    <p className={styles.inlineWarning} role="status">
                      {t("combinedTiming")}
                    </p>
                  )}
                </fieldset>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
