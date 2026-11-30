"use client";

import { useEffect, useState } from "react";
import { api } from "@/services/api";

export interface DiscoveredPod {
  name: string;
  status: string;
  ports: number[];
}

export interface QuickPodTarget {
  key: string;
  value: string;
  count: number;
  pods: DiscoveredPod[];
  ports: number[];
}

export type PodLabelCounts = Map<string, Map<string, number>>;
export type PodLabelDetails = Map<string, Map<string, DiscoveredPod[]>>;

export interface PodInventory {
  scope: string;
  labels: PodLabelCounts;
  podsByLabel: PodLabelDetails;
  primaryKeys: string[];
  otherKeys: string[];
  quickTargets: QuickPodTarget[];
  totalPods: number;
  failed: boolean;
}

const PRIMARY_LABEL_KEYS = [
  "app",
  "app.kubernetes.io/name",
  "app.kubernetes.io/component",
  "app.kubernetes.io/instance",
  "service",
  "component",
  "tier",
  "k8s-app",
  "release",
  "workload",
];

const NOISY_LABEL_KEYS = new Set([
  "pod-template-hash",
  "controller-revision-hash",
  "pod-template-generation",
  "statefulset.kubernetes.io/pod-name",
  "apps.kubernetes.io/pod-index",
  "job-name",
  "batch.kubernetes.io/job-name",
  "controller-uid",
  "batch.kubernetes.io/controller-uid",
]);

function uniquePorts(pods: DiscoveredPod[]): number[] {
  const set = new Set<number>();
  for (const pod of pods) {
    for (const port of pod.ports) {
      if (Number.isInteger(port) && port >= 1 && port <= 65535 && port !== 8000) {
        set.add(port);
      }
    }
  }
  return [...set].sort((a, b) => a - b);
}

export function usePodLabels(cluster: string, namespace: string, enabled: boolean) {
  const scope = JSON.stringify([cluster, namespace]);
  const [result, setResult] = useState<PodInventory>();
  const [attempt, retry] = useState(0);

  useEffect(() => {
    setResult(undefined);
    if (!enabled || !cluster || !namespace || namespace === "all") return;

    let active = true;
    api.listPods(cluster, namespace).then(pods => {
      if (!active) return;

      const labels: PodLabelCounts = new Map();
      const podsByLabel: PodLabelDetails = new Map();
      let totalPods = 0;

      for (const pod of pods || []) {
        if ((pod.namespace && pod.namespace !== namespace) || pod.status === "Succeeded" || pod.status === "Failed") {
          continue;
        }
        totalPods += 1;
        const podInfo: DiscoveredPod = {
          name: pod.name || "pod",
          status: pod.status || "Running",
          ports: Array.isArray(pod.ports) ? pod.ports : [],
        };
        for (const [key, value] of Object.entries(pod.labels || {})) {
          if (!value) continue;
          const values = labels.get(key) ?? new Map<string, number>();
          values.set(value, (values.get(value) ?? 0) + 1);
          labels.set(key, values);

          const detailValues = podsByLabel.get(key) ?? new Map<string, DiscoveredPod[]>();
          const existing = detailValues.get(value) ?? [];
          existing.push(podInfo);
          detailValues.set(value, existing);
          podsByLabel.set(key, detailValues);
        }
      }

      const allKeys = [...labels.keys()];
      const primaryKeys = PRIMARY_LABEL_KEYS.filter(key => labels.has(key));
      const remaining = allKeys.filter(key => !primaryKeys.includes(key));
      const cleanOther = remaining.filter(key => !NOISY_LABEL_KEYS.has(key)).sort();
      const noisyOther = remaining.filter(key => NOISY_LABEL_KEYS.has(key)).sort();
      const otherKeys = [...cleanOther, ...noisyOther];

      const quickTargets: QuickPodTarget[] = [];
      const seenValues = new Set<string>();
      const candidateKeys = primaryKeys.length > 0 ? primaryKeys : cleanOther;
      for (const key of candidateKeys) {
        const valueMap = podsByLabel.get(key);
        if (!valueMap) continue;
        const entries = [...valueMap.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
        for (const [value, matching] of entries) {
          const sig = `${key}=${value}`;
          if (seenValues.has(sig)) continue;
          seenValues.add(sig);
          quickTargets.push({
            key,
            value,
            count: matching.length,
            pods: matching,
            ports: uniquePorts(matching),
          });
          if (quickTargets.length >= 6) break;
        }
        if (quickTargets.length >= 6) break;
      }

      setResult({
        scope,
        failed: false,
        labels,
        podsByLabel,
        primaryKeys,
        otherKeys,
        quickTargets,
        totalPods,
      });
    }).catch(() => {
      if (active) {
        setResult({
          scope,
          failed: true,
          labels: new Map(),
          podsByLabel: new Map(),
          primaryKeys: [],
          otherKeys: [],
          quickTargets: [],
          totalPods: 0,
        });
      }
    });
    return () => { active = false; };
  }, [scope, cluster, namespace, enabled, attempt]);

  const inventory = enabled && result?.scope === scope ? result : undefined;
  return {
    inventory,
    loading: Boolean(enabled && cluster && namespace && namespace !== "all" && !inventory),
    refresh: () => { setResult(undefined); retry(n => n + 1); },
  };
}
