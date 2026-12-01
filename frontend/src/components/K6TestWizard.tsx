"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Layers3,
  Play,
  Server,
  SlidersHorizontal,
  SquareCheckBig,
} from "lucide-react";
import { usePodLabels } from "./usePodLabels";
import CombinedTestForm, { actionLabels } from "@/components/CombinedTestForm";
import { type CombinedTest, defaultCombinedTest, startingStages, combinedTestError, hasChaos } from "@/utils/combinedTest";
import styles from "./K6TestWizard.module.css";
import GuidedHTTPForm from "@/components/GuidedHTTPForm";
import { defaultGuidedTest, validateGuidedTest } from "@/utils/guidedTest";
import { guidedDraftKey, parseGuidedDraft, serializeGuidedDraft } from "@/utils/guidedDraft";
import SimpleTestSteps from "@/components/SimpleTestSteps";
import Modal from "@/components/ui/Modal";
import PreflightPanel from "@/components/guardian/PreflightPanel";
import K6ScriptEditor from "@/components/K6ScriptEditor";
import { usePreferences } from "@/components/PreferencesContext";
import { getK6WorkspaceCopy } from "@/i18n/k6Workspace";
import { testWizardErrorLabel } from "@/i18n/testWizardErrors";
import { api, ClusterConfig, K6Template, RunDefaults, type S3TestPayloadMetadata } from "@/services/api";
import { isValidCron, nextCronOccurrences } from "@/utils/k6Operations";
import { parseStagesFromScript } from "@/utils/k6ScriptStages";
import {
  buildWizardWorkload, describeS3Payloads, describeWizardPayloads, emptyRunDefaults,
  extractEnvVarsFromScript, finalWizardScript, normalizeRunDefaults, normalizeWizardTemplate,
  prepareWizardScript, reconcileEnvironment, reviewWizardEnvironment, sanitizeK8sName, wizardDefaults,
  type DatasetFile, type EnvironmentEntry, type InlinePayloadDraft, type LaunchKind,
  type S3PayloadDraft, type SectionIssue, type TestWizardDraft, type WizardReview, type WizardScript,
} from "@/utils/testWizardDraft";
import {
  clusterImageContext,
  resolveClusterImage,
} from "@/utils/clusterImage";

interface K6TestWizardProps {
  open: boolean;
  advancedMode: boolean;
  initialAction?: "now" | "schedule";
  onClose: () => void;
  onCreated: (result?: { name: string; clusterId: string; namespace: string; scheduled: boolean; follow?: boolean }) => void;
}

type SchedulePreset = "daily" | "weekly" | "monthly" | "custom";
const payloadAlias = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const inlineSize = (content: string) => new TextEncoder().encode(content).byteLength;
const inlinePreviewLimit = 2048;
const sensitivePreview = /AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|x-amz-(credential|signature|security-token)|password|secret|credential|token|api[_-]?key/i;
function validJSON(content: string) {
  try { JSON.parse(content); return true; } catch { return false; }
}
type TestActionId =
  | "http"
  | "auth"
  | "graphql"
  | "websocket"
  | "s3"
  | "sqs";

type ActionDefinition = {
  key: string;
  secret?: boolean;
};

type TestAction = {
  id: TestActionId;
  title: string;
  description: string;
  env: string[];
  definitions: ActionDefinition[];
  snippet: string;
};

const chaosChoices = [
  ["pod_kill", "wizardKill"],
  ["network_latency", "wizardLatency"],
  ["network_error", "wizardErrors"],
  ["request_loss", "wizardLoss"],
  ["network_outage", "wizardOutage"],
] as const;

const thresholdTargetLabels = {
  http_req_duration: "wizardTargetDuration", http_req_failed: "wizardTargetErrorRate",
  http_reqs: "wizardTargetRequests", vus: "wizardTargetVUs",
} as const;


const TEST_ACTIONS: Array<Omit<TestAction, "title" | "description">> = [
  {
    id: "http",
    env: ["TARGET_URL"],
    definitions: [{ key: "TARGET_URL" }],
    snippet: `// Action: API HTTP / REST
  const response = http.get(__ENV.TARGET_URL);
  check(response, { 'HTTP status is 2xx': (r) => r.status >= 200 && r.status < 300 });`,
  },
  {
    id: "auth",
    env: ["AUTH_URL", "API_URL", "USERNAME", "PASSWORD"],
    definitions: [
      { key: "AUTH_URL" }, { key: "API_URL" }, { key: "USERNAME" }, { key: "PASSWORD", secret: true },
    ],
    snippet: `// Action: authentification
  const login = http.post(__ENV.AUTH_URL, JSON.stringify({ username: __ENV.USERNAME, password: __ENV.PASSWORD }), {
    headers: { 'Content-Type': 'application/json' },
  });
  check(login, { 'login succeeded': (r) => r.status === 200 });
  const token = login.json('access_token');
  const response = http.get(__ENV.API_URL, { headers: { Authorization: \`Bearer \${token}\` } });
  check(response, { 'authenticated request succeeded': (r) => r.status === 200 });`,
  },
  {
    id: "graphql",
    env: ["GRAPHQL_URL"],
    definitions: [{ key: "GRAPHQL_URL" }],
    snippet: `// Action: GraphQL
  const response = http.post(__ENV.GRAPHQL_URL, JSON.stringify({ query: '{ __typename }' }), {
    headers: { 'Content-Type': 'application/json' },
  });
  check(response, { 'GraphQL response has no errors': (r) => r.status === 200 && !r.json('errors') });`,
  },
  {
    id: "websocket",
    env: ["WS_URL"],
    definitions: [{ key: "WS_URL" }],
    snippet: `// Action: WebSocket (add: import ws from 'k6/ws'; at the top of this script)
  // const response = ws.connect(__ENV.WS_URL, {}, (socket) => socket.close());
  // check(response, { 'WebSocket connected': (r) => r && r.status === 101 });`,
  },
  {
    id: "s3",
    env: ["S3_PRESIGNED_URL"],
    definitions: [{ key: "S3_PRESIGNED_URL" }],
    snippet: `// Action: Amazon S3 via URL présignée
  const response = http.get(__ENV.S3_PRESIGNED_URL);
  check(response, { 'S3 object downloaded': (r) => r.status === 200 });`,
  },
  {
    id: "sqs",
    env: ["SQS_PROXY_URL"],
    definitions: [{ key: "SQS_PROXY_URL" }],
    snippet: `// Action: Amazon SQS via un endpoint applicatif/proxy
  const response = http.post(__ENV.SQS_PROXY_URL, JSON.stringify({ message: 'k6 test message' }), {
    headers: { 'Content-Type': 'application/json' },
  });
  check(response, { 'SQS message accepted': (r) => r.status >= 200 && r.status < 300 });`,
  },
];

function getTestActions(copy: ReturnType<typeof getK6WorkspaceCopy>): TestAction[] {
  const content: Record<TestActionId, Pick<TestAction, "title" | "description">> = {
    http: { title: copy.actionHttpTitle, description: copy.actionHttpDescription },
    auth: { title: copy.actionAuthTitle, description: copy.actionAuthDescription },
    graphql: { title: copy.actionGraphqlTitle, description: copy.actionGraphqlDescription },
    websocket: { title: copy.actionWebsocketTitle, description: copy.actionWebsocketDescription },
    s3: { title: copy.actionS3Title, description: copy.actionS3Description },
    sqs: { title: copy.actionSqsTitle, description: copy.actionSqsDescription },
  };
  return TEST_ACTIONS.map((action) => ({ ...action, ...content[action.id] }));
}

export { extractEnvVarsFromScript } from "@/utils/testWizardDraft";

const FALLBACK_SCRIPT = `import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '30s', target: 10 },
    { duration: '1m', target: 25 },
    { duration: '30s', target: 0 },
  ],
};

export default function () {
  const response = http.get('https://test.k6.io');
  check(response, { 'status is 200': (r) => r.status === 200 });
  sleep(1);
}`;


export default function K6TestWizard(props: K6TestWizardProps) {
  return props.open ? <WizardSession {...props} /> : null;
}

function WizardSession(props: K6TestWizardProps) {
  const [mode, setMode] = useState<"combined" | "http" | "advanced">(props.initialAction === "schedule" ? "advanced" : "combined");
  return <WizardForm key={mode} {...props} simple={mode !== "advanced"} graphical={mode === "combined"}
    advancedMode={props.advancedMode || mode === "advanced"} onHttp={() => setMode("http")} onAdvanced={() => setMode("advanced")} />;
}

function WizardForm({
  open,
  advancedMode,
  simple, graphical, onHttp,
  onAdvanced,
  initialAction = "now",
  onClose,
  onCreated,
}: K6TestWizardProps & { simple: boolean; graphical: boolean; onHttp: () => void; onAdvanced: () => void }) {
  const { lang, t } = usePreferences();
  const copy = getK6WorkspaceCopy(lang);
  const testActions = useMemo(() => getTestActions(copy), [copy]);
  const [goalEnabled, setGoalEnabled] = useState(false);
  const [destinations, setDestinations] = useState<{ cluster: string; namespace: string }[]>([]);
  const [step, setStep] = useState(0);
  const [scriptOverride, setScriptOverride] = useState<{ value: string; baseline: string } | null>(null);
  const configSection = useRef<number | null>(null);
  const configSections = useRef<Array<HTMLDivElement | null>>([]);
  const graphicalHeading = useRef<HTMLHeadingElement>(null);
  const graphicalBody = useRef<HTMLDivElement>(null);
  const focusGraphicalStep = useRef(false);
  const showGraphicalStep = (nextStep: number) => {
    focusGraphicalStep.current = true;
    setStep(nextStep);
  };
  useEffect(() => {
    if (!focusGraphicalStep.current) return;
    focusGraphicalStep.current = false;
    graphicalBody.current?.scrollTo?.({ top: 0 });
    const section = configSection.current;
    configSection.current = null;
    if (step === 0 && section !== null) {
      configSections.current[section]?.focus();
    } else {
      graphicalHeading.current?.focus({ preventScroll: true });
    }
  }, [step]);
  const [combinedMode, setCombinedMode] = useState(graphical);
  const [combined, setCombined] = useState<CombinedTest>({ ...defaultCombinedTest, stages: startingStages, vus: 1, duration: 30, latencyDuration: 10, labelKey: "" });
  const [guidedMode, setGuidedMode] = useState(simple && !graphical);
  const [guided, setGuided] = useState(simple ? { ...defaultGuidedTest, vus: 1, durationSeconds: 30 } : { ...defaultGuidedTest });
  const [runSuffix, setRunSuffix] = useState("");
  const [draftNotice, setDraftNotice] = useState("");
  const [clusters, setClusters] = useState<ClusterConfig[]>([]);
  const [templates, setTemplates] = useState<K6Template[]>([]);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [serviceAccounts, setServiceAccounts] = useState<string[]>([]);
  const [serviceAccountsLoading, setServiceAccountsLoading] = useState(false);
  const [serviceAccountsError, setServiceAccountsError] = useState(false);
  const [defaults, setDefaults] = useState<RunDefaults>(emptyRunDefaults);
  const [templateId, setTemplateId] = useState("");
  const [clusterId, setClusterId] = useState("");
  const [namespace, setNamespace] = useState("");
  const [serviceAccount, setServiceAccount] = useState("");
  const [name, setName] = useState("");
  const [script, setScript] = useState(FALLBACK_SCRIPT);
  const [parallelism, setParallelism] = useState(wizardDefaults.parallelism);
  const [cpu, setCpu] = useState(wizardDefaults.cpu);
  const [memory, setMemory] = useState(wizardDefaults.memory);
  const [image, setImage] = useState("");
  const [output, setOutput] = useState("");
  const [useDefaultOutput, setUseDefaultOutput] = useState(false);
  const [envVars, setEnvVars] = useState<EnvironmentEntry[]>([]);
  const [action, setAction] = useState<"now" | "schedule">(initialAction);
  const [launchKind, setLaunchKind] = useState<LaunchKind>("testrun");
  const [preset, setPreset] = useState<SchedulePreset>("daily");
  const [hour, setHour] = useState("09");
  const [weekDay, setWeekDay] = useState("1");
  const [monthDay, setMonthDay] = useState("1");
  const [customCron, setCustomCron] = useState("0 9 * * *");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [preflightOpen, setPreflightOpen] = useState(false);

  const [datasetFiles, setDatasetFiles] = useState<string[]>([]);
  const [s3Payloads, setS3Payloads] = useState<S3PayloadDraft[]>([]);
  const [inlinePayloads, setInlinePayloads] = useState<InlinePayloadDraft[]>([]);
  const [s3Check, setS3Check] = useState<{ request: string; metadata?: S3TestPayloadMetadata[]; error?: string }>();
  const s3CheckController = useRef<AbortController | null>(null);
  const [payloadCapability, setPayloadCapability] = useState<{ target: string; enabled?: boolean; local?: boolean }>();
  const s3Target = clusterId && namespace ? JSON.stringify([clusterId, namespace]) : "";
  const s3Available = payloadCapability?.target === s3Target && payloadCapability?.enabled === true;
  const inlineAvailable = payloadCapability?.target === s3Target && payloadCapability?.local === true;
  useEffect(() => {
    if (!s3Target) return;
    const controller = new AbortController();
    api.getTestPayloadCapabilities(clusterId, namespace, controller.signal)
      .then(result => { if (!controller.signal.aborted) setPayloadCapability({ target: s3Target, ...result }); })
      .catch(() => {});
    return () => controller.abort();
  }, [clusterId, namespace, s3Target, simple]);
  useEffect(() => () => { s3CheckController.current?.abort(); }, [step, clusterId, namespace, serviceAccount, s3Payloads]);
  const [availableFiles, setAvailableFiles] = useState<DatasetFile[]>([]);
  const [thresholdMetric, setThresholdMetric] = useState<keyof typeof thresholdTargetLabels>("http_req_duration");
  const [thresholds, setThresholds] = useState<{ metric: string; comparator: string; value: number }[]>([]);
  const [selectedActions, setSelectedActions] = useState<TestActionId[]>([]);
  const wizardSessionRef = useRef(0);
  const allowAutoTemplateRef = useRef(true);

  useEffect(() => {
    if (open && step > 0) {
      allowAutoTemplateRef.current = false;
    }
  }, [open, step]);

  useEffect(() => {
    const fetchAvailableFiles = async () => {
      try {
        const files = await api.listFiles();
        setAvailableFiles(files || []);
      } catch (err) {
        console.error('Failed to load files', err);
      }
    };
    fetchAvailableFiles();
  }, []);

  const selectedTemplate = templates.find(
    (template) => template.id === templateId,
  );
  const selectedCluster = useMemo(
    () => clusters.find((cluster) => cluster.id === clusterId),
    [clusters, clusterId],
  );
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const cron = useMemo(() => {
    const normalizedHour = String(Math.max(0, Math.min(23, Number(hour) || 0)));
    if (preset === "daily") return `0 ${normalizedHour} * * *`;
    if (preset === "weekly") return `0 ${normalizedHour} * * ${weekDay}`;
    if (preset === "monthly") return `0 ${normalizedHour} ${monthDay} * *`;
    return customCron.trim();
  }, [customCron, hour, monthDay, preset, weekDay]);
  const occurrences = useMemo(
    () => nextCronOccurrences(cron, new Date(), 3),
    [cron],
  );

  const steps = [
    { label: t("quickPrepare"), icon: SlidersHorizontal },
    { label: copy.stepReview, icon: Check },
  ];
  const configurationSections = [copy.stepTemplate, copy.stepTarget, copy.stepLoad, copy.stepResources, copy.stepLaunch];

  useEffect(() => {
    if (!open) {
      setClusterId("");
      setNamespace("");
      setNamespaces([]);
      setServiceAccount("");
      setServiceAccounts([]);
      allowAutoTemplateRef.current = true;
      return;
    }

    const session = wizardSessionRef.current + 1;
    wizardSessionRef.current = session;
    allowAutoTemplateRef.current = true;

    const timer = window.setTimeout(() => {
      setStep(0);
      setScriptOverride(null);
      setDraftNotice("");
      setRunSuffix(crypto.randomUUID().slice(0, 8));
      setError("");
      setAction(initialAction);
      setTemplateId("");
      setName(graphical ? "combined-test" : simple ? "http-test" : "");
      setScript(FALLBACK_SCRIPT);
      setParallelism(wizardDefaults.parallelism);
      setCpu(wizardDefaults.cpu);
      setMemory(wizardDefaults.memory);
      setImage("");
      setOutput("");
      setEnvVars([]);
      setThresholds([]);
      setSelectedActions([]);
      setDatasetFiles([]);
      setClusterId("");
      setNamespace("");
      setNamespaces([]);
      setServiceAccount("");
      setServiceAccounts([]);
      setLoading(true);
      Promise.all([
        api.getClusters(),
        simple ? Promise.resolve([]) : api.getTemplates(),
        api.getRunDefaults().catch(() => emptyRunDefaults),
      ])
        .then(async ([clusterData, templateData, defaultData]) => {
          if (wizardSessionRef.current !== session) return;
          const availableClusters = clusterData || [];
          setClusters(availableClusters);
          setTemplates(templateData || []);
          setDefaults(defaultData);
          const normalized = normalizeRunDefaults(defaultData);
          setEnvVars([]);
          setOutput("");
          setUseDefaultOutput(defaultData.use_output);
          setImage(normalized.image);
          if (simple) {
            const groups = await Promise.allSettled(availableClusters.map(async c =>
              (await api.getNamespaces(c.id)).map(namespace => ({ cluster: c.id, namespace }))
            ));
            if (wizardSessionRef.current !== session) return;
            const choices = groups.flatMap(group => group.status === "fulfilled" ? group.value : []);
            const unavailable = groups.some(group => group.status === "rejected");
            if (unavailable) setError(copy.loadError);
            setDestinations(choices);
            if (!unavailable) {
              const uniqueClusters = Array.from(new Set(choices.map(c => c.cluster)));
              if (choices.length === 1) {
                setClusterId(choices[0].cluster);
                setNamespace(choices[0].namespace);
              } else if (uniqueClusters.length === 1) {
                setClusterId(uniqueClusters[0]);
              }
            }
            return;
          }
          if (availableClusters[0]) {
            setClusterId(availableClusters[0].id);
          }
          if (templateData[0] && allowAutoTemplateRef.current) {
            applyTemplate(templateData[0], defaultData.env_vars);
          }
        })
        .catch((reason) =>
          setError(reason instanceof Error ? reason.message : copy.loadError),
        )
        .finally(() => setLoading(false));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [copy.loadError, initialAction, open, simple, graphical]);

  useEffect(() => {
    if (simple || !open || clusters.length === 0) return;
    setClusterId((current) =>
      clusters.some((cluster) => cluster.id === current)
        ? current
        : clusters[0].id,
    );
  }, [clusters, open, simple]);

  useEffect(() => {
    if (simple || !clusterId || !open) return;
    api
      .getNamespaces(clusterId)
      .then((items) => {
        const next = items || [];
        setNamespaces(next);
        setNamespace((current) =>
          next.includes(current) ? current : next[0] || "",
        );
      })
      .catch(() => {
        setNamespaces([]);
        setNamespace("");
      });
  }, [clusterId, open, simple]);

  useEffect(() => {
    if ((simple && !s3Available) || !clusterId || !namespace || !open) {
      setServiceAccounts([]);
      setServiceAccountsLoading(false);
      setServiceAccountsError(false);
      return;
    }
    let active = true;
    setServiceAccountsLoading(true);
    setServiceAccountsError(false);
    setServiceAccounts([]);
    api
      .getServiceAccounts(clusterId, namespace)
      .then((items) => {
        if (active) {
          setServiceAccounts(items || []);
          setServiceAccount(current => items?.includes(current) ? current : "");
        }
      })
      .catch(() => {
        if (active) {
          setServiceAccounts([]);
          setServiceAccountsError(true);
        }
      })
      .finally(() => {
        if (active) setServiceAccountsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clusterId, namespace, open, simple, s3Available]);

  useEffect(() => {
    if (parallelism > 1) {
      setLaunchKind("testrun");
    } else {
      setLaunchKind("job");
    }
  }, [parallelism]);

  useEffect(() => {
    setEnvVars(current => reconcileEnvironment(current, extractEnvVarsFromScript(script)));
  }, [script]);

  function applyTemplate(template: K6Template, defaultEnvVars?: EnvironmentEntry[]) {
    const next = normalizeWizardTemplate(template, FALLBACK_SCRIPT, defaultEnvVars ?? defaults.env_vars ?? []);
    allowAutoTemplateRef.current = false;
    setTemplateId(next.id);
    setName(next.name);
    setGuidedMode(false);
    setCombinedMode(false);
    setSelectedActions([]);
    setScript(next.script);
    setParallelism(next.parallelism);
    setCpu(next.cpu);
    setMemory(next.memory);
    setImage(next.image);
    setEnvVars(next.environment);
  }
  const toggleTestAction = (testAction: TestAction) => {
    const selected = selectedActions.includes(testAction.id);
    if (selected) {
      setSelectedActions((current) => current.filter((id) => id !== testAction.id));
      setScript((current) =>
        current.replace(
          new RegExp(
            `\\n?\\s*// BEGIN k6 action: ${testAction.id}[\\s\\S]*?\\s*// END k6 action: ${testAction.id}\\n?`,
          ),
          "\n",
        ),
      );
      return;
    }

    setSelectedActions((current) => [...current, testAction.id]);
    setEnvVars(current => reconcileEnvironment(current, testAction.env));
    setScript((current) => {
      if (current.includes(`// BEGIN k6 action: ${testAction.id}`)) return current;
      const trimmed = current.trimEnd();
      const lastBrace = trimmed.lastIndexOf("}");
      const insertion = `\n\n  // BEGIN k6 action: ${testAction.id}\n  {\n    ${testAction.snippet.replace(/\n/g, "\n    ")}\n  }\n  // END k6 action: ${testAction.id}\n`;
      return lastBrace >= 0
        ? `${trimmed.slice(0, lastBrace)}${insertion}}${trimmed.slice(lastBrace + 1)}`
        : `${trimmed}${insertion}`;
    });
  };

  const setEnvVarValue = (key: string, value: string) => {
    setEnvVars((current) => {
      const existingIndex = current.findIndex((item) => item.key === key);
      if (existingIndex === -1) return [...current, { key, value }];
      const next = [...current];
      next[existingIndex] = { ...next[existingIndex], value };
      return next;
    });
  };

  const validateConfiguration = (): SectionIssue | null => {
    if (!simple && !templateId) return [0, copy.required];
    if (!clusterId || !namespace || (!simple && !name.trim())) return [1, copy.required];
    if (combinedError) return [2, t(combinedError)];
    if (guidedMode && !validateGuidedTest(guided)) return [2, t("guidedInvalid")];
    if (prepared.error || !finalScript.trim()) return [2, prepared.error || copy.required];
    if (scriptOverride) {
      const baselineKeys = new Set(extractEnvVarsFromScript(scriptOverride.baseline));
      const missing = extractEnvVarsFromScript(finalScript).find(key =>
        !baselineKeys.has(key) && !envVars.some(entry => entry.key === key && entry.value !== ""));
      if (missing) return [2, t("wizardMissingEnv", { name: missing })];
    }
    if (!Number.isInteger(parallelism) || parallelism < 1) return [3, copy.required];
    if (s3Payloads.length > 0 && (!s3Available || !serviceAccounts.includes(serviceAccount) ||
      s3Payloads.some(item => !payloadAlias.test(item.alias) || !item.bucket || !item.key || !item.region))) return [3, t("wizardS3Invalid")];
    const aliases = [...s3Payloads, ...inlinePayloads].map(item => item.alias).concat(uploads.map(file => file.filename));
    if (aliases.length > 64 || new Set(aliases).size !== aliases.length ||
      (inlinePayloads.length > 0 && !inlineAvailable) ||
      inlinePayloads.some(item => !payloadAlias.test(item.alias) || inlineSize(item.content) > 128 * 1024 ||
        (item.json && !validJSON(item.content))) ||
      uploads.some(file => file.size_bytes > 256 * 1024) ||
      inlinePayloads.reduce((size, item) => size + inlineSize(item.content), 0) + uploads.reduce((size, file) => size + file.size_bytes, 0) > 512 * 1024) {
      return [3, t("wizardLocalPayloadInvalid")];
    }
    if (action === "schedule" && !isValidCron(cron)) return [4, copy.invalidCron];
    return null;
  };

  const showConfiguration = (section?: number) => {
    setS3Check(current => current?.metadata || current?.error ? current : undefined);
    if (step === 0 && section !== undefined) {
      configSections.current[section]?.focus();
      return;
    }
    configSection.current = section ?? null;
    showGraphicalStep(0);
  };

  const next = () => {
    const issue = validateConfiguration();
    setError(issue?.[1] ?? "");
    if (issue) showConfiguration(issue[0]);
    else showGraphicalStep(1);
  };

  const composedChaos = combinedMode && hasChaos(combined);
  const discovery = usePodLabels(
    clusterId,
    namespace,
    combinedMode && Boolean(clusterId && namespace && (graphical || composedChaos)),
  );
  const podTargets = composedChaos ? combined.actions.flatMap(action => {
    if (action === "http") return [];
    const settings = { ...combined, ...combined.faults?.[action] };
    return [{
      action,
      settings,
      count: discovery.inventory?.labels.get(settings.labelKey)?.get(settings.labelValue) ?? 0,
    }];
  }) : [];
  const missingPodTarget = podTargets.some(target => !target.count);
  const exceedsPodCount = podTargets.some(({ action, settings, count }) =>
    action === "pod_kill" && count > 0 && settings.podCount > count,
  );
  const combinedError = combinedMode
    ? missingPodTarget ? "podLabelChoose"
      : exceedsPodCount ? "combinedPodCountError"
      : combinedTestError(combined) || (composedChaos && parallelism !== 1 ? "combinedSingleRunner" : "")
    : "";
  const resourceName = (guidedMode || combinedMode) ? `${sanitizeK8sName(name).slice(0, 40)}-${runSuffix}` : sanitizeK8sName(name);
  const scriptDraft = useMemo<WizardScript>(() => {
    if (combinedMode) return { mode: "combined", options: combined, includeSummary: graphical };
    if (guidedMode) return { mode: "guided", options: guided, quickGoal: simple ? goalEnabled : undefined };
    return { mode: "manual", source: script };
  }, [combinedMode, combined, graphical, guidedMode, guided, simple, goalEnabled, script]);
  const prepared = useMemo(() => {
    try {
      return { script: prepareWizardScript(scriptDraft, { cluster: clusterId, namespace, run: resourceName }, thresholds), error: "" };
    } catch {
      return { script, error: t("guidedScriptInvalid") };
    }
  }, [scriptDraft, clusterId, namespace, resourceName, thresholds, script, t]);
  const finalScript = finalWizardScript({ preparedScript: prepared.script, override: scriptOverride });
  const uploads = inlineAvailable ? availableFiles.filter(file =>
    file.fileId && payloadAlias.test(file.filename) && datasetFiles.includes(file.filename) && !finalScript.includes("/datasets/")) : [];
  const s3PayloadRequest = describeS3Payloads(s3Payloads);
  const s3RequestKey = JSON.stringify([clusterId, namespace, serviceAccount, s3PayloadRequest]);
  const s3Result = s3Check?.request === s3RequestKey ? s3Check : undefined;
  const s3Checking = Boolean(s3Result && !s3Result.metadata && !s3Result.error);
  const checkS3 = async () => {
    s3CheckController.current?.abort();
    const controller = new AbortController();
    s3CheckController.current = controller;
    setS3Check({ request: s3RequestKey });
    try {
      const metadata = await api.checkS3TestPayloads(clusterId, namespace, {
        payloadVersion: 1, payloads: s3PayloadRequest, serviceAccount,
      }, controller.signal);
      if (!controller.signal.aborted) setS3Check({ request: s3RequestKey, metadata });
    } catch (error) {
      if (!controller.signal.aborted) setS3Check({ request: s3RequestKey, error: t(testWizardErrorLabel(error) ?? "wizardS3Failed") });
    }
  };
  const draftKey = () => guidedDraftKey(localStorage.getItem("username") || "", localStorage.getItem("active_workspace_id") || "default");
  const saveDraft = () => {
    try {
      localStorage.setItem(draftKey(), serializeGuidedDraft({ version: 1, guided, clusterId, namespace, name, parallelism, cpu, memory }));
      setDraftNotice(t("guidedSaved"));
    } catch { setDraftNotice(t("guidedDraftError")); }
  };
  const restoreDraft = () => {
    try {
      const raw = localStorage.getItem(draftKey());
      if (!raw) { setDraftNotice(t("guidedNoDraft")); return; }
      const draft = parseGuidedDraft(raw);
      allowAutoTemplateRef.current = false;
      setGuidedMode(true); setCombinedMode(false); setTemplateId("guided-http"); setGuided(draft.guided);
      setName(draft.name); setParallelism(draft.parallelism); setCpu(draft.cpu); setMemory(draft.memory);
      setClusterId(clusters.some(c => c.id === draft.clusterId) ? draft.clusterId : "");
      setNamespace(draft.namespace); setThresholds([]); setDatasetFiles([]); setEnvVars([]); setSelectedActions([]);
      setDraftNotice(""); showConfiguration(2);
    } catch { setDraftNotice(t("guidedDraftError")); }
  };

  const rawRunnerImage = image.trim() || (defaults.use_image ? defaults.image_url : "") || selectedTemplate?.runner_image || "";
  const effectiveRunnerImage = rawRunnerImage.includes("AWS_")
    ? resolveClusterImage(rawRunnerImage, clusterImageContext(selectedCluster))
    : rawRunnerImage;

  const draft: TestWizardDraft = {
    name, resourceName, template: selectedTemplate, script: scriptDraft, preparedScript: prepared.script, override: scriptOverride,
    runner: { image: effectiveRunnerImage, cpu, memory, parallelism, serviceAccount, environment: envVars, output, useDefaultOutput },
    execution: action === "schedule" ? { kind: "cronjob", cron } : { kind: launchKind },
    payloads: describeWizardPayloads(s3PayloadRequest, s3Result?.metadata, inlinePayloads, uploads),
    datasetFiles: datasetFiles.filter(filename => !uploads.some(file => file.filename === filename)),
  };

  const submit = () => {
    if (s3Checking) return;
    const issue = validateConfiguration();
    if (issue) {
      setError(issue[1]);
      if (!simple) showConfiguration(issue[0]);
      return;
    }
    setPreflightOpen(true);
  };

  const create = async (validationRunId: string) => {
    setLoading(true);
    setError("");
    try {
      const created = await api.createCRD(
        clusterId,
        namespace,
        buildWizardWorkload(draft, validationRunId),
      );
      setPreflightOpen(false);
      if (guidedMode && !simple) saveDraft();
      onCreated({ name: created.metadata?.name || resourceName, clusterId, namespace, scheduled: action === "schedule", follow: simple });
      onClose();
    } catch (reason) {
      setPreflightOpen(false);
      const label = testWizardErrorLabel(reason);
      setError(label ? t(label) : reason instanceof Error ? reason.message : copy.createError);
    } finally {
      setLoading(false);
    }
  };

  const reviewStages = combinedMode ? combined.stages ?? [] : parseStagesFromScript(finalScript);
  const formatPayloadSize = (bytes: number) => Intl.NumberFormat(lang, { style: "unit", unit: "byte" }).format(bytes);
  const reviewRows: WizardReview["rows"] = [
    [copy.name, resourceName],
    [copy.chooseTemplate, combinedMode ? t("combinedTitle") : guidedMode ? t("guidedTitle") : selectedTemplate?.name || "—"],
    [
      copy.target,
      `${clusters.find((cluster) => cluster.id === clusterId)?.name || clusterId} / ${namespace}`,
    ],
    [copy.serviceAccount, serviceAccount || copy.defaultServiceAccount],
    ...(combinedMode ? [[copy.actionsTitle, combined.actions.map(action => t(actionLabels[action])).join(" + ")] as const] : []),
    ...(!combinedMode && selectedActions.length ?
      [[copy.actionsTitle, testActions.filter(action => selectedActions.includes(action.id)).map(action => action.title).join(" + ")] as const] : []),
    ...(guidedMode && !simple ? [[t("guidedMethod"), guided.method], [t("guidedVUs"), String(guided.vus)], [t("guidedDuration"), String(guided.durationSeconds)]] as const : []),
    ...(!graphical && reviewStages.length > 0 ?
      [[copy.stepLoad, reviewStages.map(({ duration, target }) => `${duration} → ${target} VUs`).join(" · ")] as const] : []),
    [copy.parallelism, String(parallelism)],
    [copy.cpu, cpu],
    [copy.memory, memory],
    [copy.image, effectiveRunnerImage || "grafana/k6"],
    [copy.output, output.trim() ? "••••••" : useDefaultOutput ? copy.useDefaultOutput : "—"],
    [copy.type, launchKind === "job" ? "Job" : "TestRun"],
    [
      copy.executionType,
      action === "schedule"
        ? copy.plan
        : launchKind === "job"
          ? "Job"
          : "TestRun",
    ],
    ...(action === "schedule"
      ? [
          [copy.cron, cron],
          [copy.timezone, timezone],
        ] as const
      : []),
  ];
  const review: WizardReview = { rows: reviewRows, environment: reviewWizardEnvironment(draft) };
  const scriptReview = (
    <section className="min-w-0 space-y-3">
      <label className="block space-y-2 text-sm font-medium">
        <span>{copy.script}</span>
        <textarea
          dir="ltr" spellCheck={false} rows={16} value={finalScript}
          className="block w-full rounded-xl border border-slate-500 bg-white p-3 font-mono text-xs text-slate-900 dark:bg-slate-950 dark:text-slate-100"
          onChange={event => setScriptOverride({ value: event.target.value, baseline: scriptOverride?.baseline ?? prepared.script })}
        />
      </label>
      {scriptOverride && (
        <>
          {scriptOverride.baseline !== prepared.script && <p role="status" className={styles.notice}>{t("wizardScriptStale")}</p>}
          <button type="button" className="underline underline-offset-4"
            onClick={() => { if (window.confirm(t("wizardRegenerateConfirm"))) setScriptOverride(null); }}>
            {t("wizardRegenerateScript")}
          </button>
        </>
      )}
    </section>
  );
  const environmentOptions = (
        <div className="space-y-3 pt-4 border-t border-slate-800/80">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
          {copy.runDefaultsEnv}
        </span>
        <button
          type="button"
          onClick={() => setEnvVars((prev) => [...prev, { key: "", value: "" }])}
          className="text-[11px] font-semibold text-purple-400 hover:text-purple-300 transition cursor-pointer"
        >
          + {copy.runDefaultsEnvAdd}
        </button>
      </div>
      {envVars.length === 0 ? (
        <p className="text-[11px] text-slate-500">—</p>
      ) : (
        <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
          {envVars.map((item, idx) => (
            <div key={idx} className="flex gap-2 items-center">
              <input
                aria-label={t("runDefaultsEnvKeyPlaceholder")} placeholder={t("runDefaultsEnvKeyPlaceholder")}
                value={item.key}
                onChange={(e) => {
                  const next = [...envVars];
                  next[idx] = { ...next[idx], key: e.target.value };
                  setEnvVars(next);
                }}
                className="flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-200"
              />
              <input
                aria-label={t("runDefaultsEnvValuePlaceholder")} placeholder={t("runDefaultsEnvValuePlaceholder")} type="password"
                value={item.value}
                onChange={(e) => {
                  const next = [...envVars];
                  next[idx] = { ...next[idx], value: e.target.value };
                  setEnvVars(next);
                }}
                className="flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-200"
              />
              <button
                type="button"
                onClick={() => {
                  setEnvVars(envVars.filter((_, i) => i !== idx));
                }}
                className="p-2 text-slate-500 hover:text-red-400 transition cursor-pointer"
                aria-label={t("delete")}
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
  const datasetOptions = (
        <div className="md:col-span-2 space-y-3 pt-3 border-t border-slate-800/80">
      <div className="flex justify-between items-center">
        <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">
          {t("wizardPayloads")} (CSV / JSON)
        </span>
        <label className={`${styles.uploadLabel} relative px-3 py-1 bg-purple-500/10 hover:bg-purple-500/20 text-purple-400 border border-purple-500/20 rounded-xl text-[10px] font-semibold cursor-pointer transition flex items-center gap-1.5`}>
                          {t("wizardUploadFile")}
          <input
            type="file"
            accept=".csv,.json"
            className="sr-only"
            onChange={async (e) => {
              if (e.target.files && e.target.files[0]) {
                const fileObj = e.target.files[0];
                const fd = new FormData();
                fd.append('file', fileObj);
                try {
                  const res = await api.uploadFile(fd);
                              setAvailableFiles(prev => [...prev.filter(file => file.filename !== res.filename), { filename: res.filename, fileId: res.fileId, size_bytes: fileObj.size }]);
                  setDatasetFiles(prev => Array.from(new Set([...prev, res.filename])));
                } catch {
                  setError(t("wizardUploadFailed"));
                }
              }
            }}
          />
        </label>
      </div>

      {availableFiles.length === 0 ? (
        <p className="text-[11px] text-slate-500 italic">—</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {availableFiles.map(({ filename: fName }) => {
            const isSelected = datasetFiles.includes(fName);
            return (
              <button
                type="button"
                key={fName}
                aria-pressed={isSelected}
                onClick={() => {
                  if (isSelected) {
                    setDatasetFiles(prev => prev.filter(f => f !== fName));
                  } else {
                    setDatasetFiles(prev => [...prev, fName]);
                  }
                }}
                className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono transition flex items-center gap-1.5 cursor-pointer ${
                  isSelected
                    ? 'bg-purple-500/10 border-purple-500/40 text-purple-400'
                    : 'bg-slate-950/40 border-slate-850 text-slate-400 hover:border-slate-800'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-purple-400' : 'bg-slate-700'}`} />
                {fName}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
  const inlineOptions = (inlineAvailable || inlinePayloads.length > 0) && (
    <section className="space-y-3 border-t pt-4">
      {inlinePayloads.map((item, index) => (
        <fieldset key={item.id} className="space-y-2 rounded-xl border border-slate-500/50 p-3">
          <legend className="px-2">{t("wizardInlinePayload")} {index + 1}</legend>
          <label className="block">
            {t("wizardS3Alias")}
            <input required dir="ltr" value={item.alias} className="block w-full rounded-lg border border-slate-500 bg-transparent px-2 py-1"
              onChange={event => setInlinePayloads(current => current.map(entry => entry.id === item.id ? { ...entry, alias: event.target.value } : entry))} />
          </label>
          <label className="block">
            {t("wizardInlineContent")}
            <textarea dir="ltr" spellCheck={false} rows={4} value={item.content}
              className="block w-full rounded-lg border border-slate-500 bg-transparent p-2 font-mono text-xs"
              onChange={event => setInlinePayloads(current => current.map(entry => entry.id === item.id ? { ...entry, content: event.target.value } : entry))} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={item.json} onChange={event =>
              setInlinePayloads(current => current.map(entry => entry.id === item.id ? { ...entry, json: event.target.checked } : entry))} />
            JSON
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={item.preview} onChange={event =>
              setInlinePayloads(current => current.map(entry => entry.id === item.id ? { ...entry, preview: event.target.checked } : entry))} />
            {t("wizardPayloadPreview")}
          </label>
          <button type="button" className="underline" onClick={() =>
            setInlinePayloads(current => current.filter(entry => entry.id !== item.id))}>{t("delete")}</button>
        </fieldset>
      ))}
      <button type="button" disabled={!inlineAvailable} className="rounded-lg border px-3 py-2 disabled:opacity-50"
        onClick={() => setInlinePayloads(current => [...current, { id: window.crypto.randomUUID(), alias: "", content: "", json: true, preview: false }])}>
        {t("wizardInlineAdd")}
      </button>
    </section>
  );
  const reviewData = (
    <div className="space-y-3 break-words">
      <section className={styles.panel}>
        <h4 className="font-semibold">{copy.runDefaultsEnv}</h4>
        {review.environment.length ? <dl className="text-xs">
          {review.environment.map(({name, display}, index) => (
            <div key={name + index} className="flex flex-wrap justify-between gap-2 py-1">
              <dt dir="ltr" className="break-all font-mono">{name}</dt>
              <dd dir="ltr" className="break-all font-mono">{display}</dd>
            </div>
          ))}
        </dl> : <p>—</p>}
      </section>
      {(datasetFiles.length > 0 || s3Payloads.length > 0 || inlinePayloads.length > 0) && <section className={styles.panel}>
        <h4 className="font-semibold">{t("wizardPayloads")}</h4>
        <ul dir="ltr" className="break-all font-mono text-xs">
          {datasetFiles.map(file => {
            const metadata = availableFiles.find(item => item.filename === file);
            const mountRoot = uploads.some(upload => upload.filename === file) ? "/payloads/" : "/datasets/";
            return <li key={file}>{mountRoot}{file}{metadata && Number.isFinite(metadata.size_bytes) && " · " + formatPayloadSize(metadata.size_bytes)}</li>;
          })}
          {inlinePayloads.map(item => <li key={item.id}>
            /payloads/{item.alias} · {item.json ? "application/json" : "text/plain"} · {formatPayloadSize(inlineSize(item.content))}
            {item.preview && inlineSize(item.content) <= inlinePreviewLimit && !sensitivePreview.test(item.content) &&
              <pre className="my-1 max-h-32 overflow-auto whitespace-pre-wrap rounded border border-slate-500 p-2">{item.content.slice(0, 512)}{item.content.length > 512 && "…"}</pre>}
          </li>)}
          {s3Payloads.map(item => {
            const metadata = s3Result?.metadata?.find(entry => entry.alias === item.alias);
            return <li key={item.id}>
              /payloads/{item.alias} · s3://{item.bucket}/{item.key} · {item.latest || metadata?.versionPolicy === "latest" ? t("wizardS3Latest") : metadata?.versionId || item.versionId || t("wizardS3Auto")}
              {metadata && <> · {formatPayloadSize(metadata.size)}{metadata.mediaType && " · " + metadata.mediaType}</>}
              {metadata?.etag && <> · ETag {metadata.etag}</>}
            </li>;
          })}
        </ul>
        {s3Payloads.length > 0 && <div className="mt-2 space-y-1">
          <button type="button" className="underline" disabled={s3Checking || loading} onClick={() => void checkS3()}>{t("wizardS3Check")}</button>
          {s3Checking && <p role="status">{copy.loading}</p>}
          {s3Result?.error && <p role="alert">{s3Result.error}</p>}
          {s3Result?.metadata && <p role="status">{t("wizardS3Checked")}</p>}
        </div>}
      </section>}
    </div>
  );
  const s3Options = (s3Available || s3Payloads.length > 0) && (
    <section className="space-y-3 border-t pt-4">
      <h4 className="font-semibold">Amazon S3</h4>
      {!s3Available && <p role="status">{t("wizardS3Invalid")}</p>}
      {simple && s3Payloads.length > 0 && <label className="grid gap-1">
        {copy.serviceAccount}
        <select required value={serviceAccount} disabled={serviceAccountsLoading}
          onChange={event => setServiceAccount(event.target.value)}>
          <option value="">{serviceAccountsLoading ? copy.serviceAccountsLoading : serviceAccountsError ? copy.serviceAccountsLoadError : copy.defaultServiceAccount}</option>
          {serviceAccounts.map(account => <option key={account} value={account}>{account}</option>)}
        </select>
      </label>}
      {s3Payloads.map((item, index) => (
        <fieldset key={item.id} className="grid gap-3 rounded-xl border border-slate-500/50 p-3 sm:grid-cols-2">
          <legend className="px-2">Amazon S3 {index + 1}</legend>
          {([
            ["alias", "wizardS3Alias"], ["bucket", "wizardS3Bucket"], ["key", "wizardS3Key"],
            ["region", "wizardS3Region"], ["versionId", "wizardS3Version"],
          ] as const).map(([field, label]) => (
            <label key={field} className="grid gap-1 text-sm">
              {t(label)}
              <input dir="ltr" required={field !== "versionId"} disabled={field === "versionId" && item.latest}
                value={item[field]} className="min-w-0 rounded-lg border border-slate-500 bg-transparent px-2 py-1"
                onChange={event => setS3Payloads(current => current.map(entry => entry.id === item.id ? { ...entry, [field]: event.target.value } : entry))}
              />
            </label>
          ))}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={item.latest} onChange={event =>
              setS3Payloads(current => current.map(entry => entry.id === item.id ? { ...entry, latest: event.target.checked } : entry))} />
            {t("wizardS3Latest")}
          </label>
          <button type="button" className="justify-self-start underline"
            onClick={() => setS3Payloads(current => current.filter(entry => entry.id !== item.id))}>{t("delete")}</button>
        </fieldset>
      ))}
      <button type="button" disabled={!s3Available || s3Payloads.length >= 16} className="rounded-lg border px-3 py-2 disabled:opacity-50"
        onClick={() => setS3Payloads(current => [...current, { id: window.crypto.randomUUID(), alias: "", bucket: "", key: "", region: "", versionId: "", latest: false }])}>
        {t("wizardS3Add")}
      </button>
    </section>
  );
  const reviewSettings = (
    <section className="rounded-2xl border border-slate-500/40 px-4">
    <dl className="divide-y divide-slate-500/40">
      {review.rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3 text-xs">
          <dt>{label}</dt>
          <dd className="min-w-0 break-words text-end font-medium">{value}</dd>
        </div>
      ))}
    </dl>
    {!simple && <div className="flex flex-wrap gap-3 border-t border-slate-500/40 py-3 text-xs">
      {configurationSections.map((label, index) => (
        <button type="button" key={label} className="underline" onClick={() => showConfiguration(index)}>{label}</button>
      ))}
    </div>}
    </section>
  );

  const targetIndex = destinations.findIndex(d => d.cluster === clusterId && d.namespace === namespace);
  const clusterChoices = useMemo(() => {
    const ids = Array.from(new Set(destinations.map(d => d.cluster)));
    return ids.map(id => ({
      id,
      name: clusters.find(c => c.id === id)?.name || id,
      namespaces: destinations.filter(d => d.cluster === id).map(d => d.namespace),
    }));
  }, [destinations, clusters]);
  const selectedClusterChoice = clusterChoices.find(c => c.id === clusterId);
  const availableClusterNamespaces = selectedClusterChoice?.namespaces ?? [];
  const resetCombinedPodTargets = () => {
    setCombined(current => ({
      ...current,
      labelKey: "",
      labelValue: "",
      faults: Object.fromEntries(
        Object.entries(current.faults ?? {}).map(([action, settings]) => [
          action,
          { ...settings, labelKey: "", labelValue: "" },
        ]),
      ),
    }));
  };
  const graphicalReady = !loading && targetIndex >= 0 && !combinedError && !prepared.error;
  const destination = (
    <div className={styles.destinationBlock}>
      <label className={styles.field}>
        <span>{copy.cluster}</span>
        <select
          value={clusterId}
          disabled={loading || !clusterChoices.length}
          onChange={event => {
            const nextCluster = event.target.value;
            const match = clusterChoices.find(c => c.id === nextCluster);
            setClusterId(nextCluster);
            setNamespace(match && match.namespaces.length === 1 ? match.namespaces[0] : "");
            resetCombinedPodTargets();
          }}
        >
          <option value="" disabled>
            {loading ? copy.loading : clusterChoices.length ? t("combinedPickCluster") : t("quickEmpty")}
          </option>
          {clusterChoices.map(item => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        <span>{copy.namespace}</span>
        <select
          value={namespace}
          disabled={loading || !clusterId || !availableClusterNamespaces.length}
          onChange={event => {
            setNamespace(event.target.value);
            resetCombinedPodTargets();
          }}
        >
          <option value="" disabled>
            {!clusterId ? t("combinedPickCluster") : t("combinedPickNamespace")}
          </option>
          {availableClusterNamespaces.map(ns => (
            <option key={ns} value={ns}>
              {ns}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
  const graphicalIssue = targetIndex < 0 ? t(destinations.length ? "quickChoose" : "quickEmpty")
    : combined.actions.includes("http") && !combined.url ? t("combinedEnterUrl")
    : missingPodTarget && !discovery.inventory ? t("podLabelLoading")
    : missingPodTarget && discovery.inventory?.failed ? t("podLabelError")
    : missingPodTarget && !discovery.inventory?.labels.size ? t("podLabelEmpty")
    : combinedError ? t(combinedError) : prepared.error;
  return (
    <>
      {graphical ? !preflightOpen && <Modal open onClose={onClose} title={copy.newTest}
        maxWidthClassName="max-w-5xl" className={`${styles.wizard} ${styles.combinedWizard}`} contained>
        <div className={styles.combinedLayout} dir={lang === "he" ? "rtl" : "ltr"}>
          <div className={styles.combinedTopBar}>
            <ol className={styles.combinedStepper} aria-label={copy.newTest}>
              <li className={styles.combinedStepItem} data-active={step === 0} data-done={step > 0} aria-current={step === 0 ? "step" : undefined}>
                <button type="button" onClick={() => showGraphicalStep(0)}>
                  <span>1</span>
                  {t("combinedTitle")}
                </button>
              </li>
              <li className={styles.combinedStepItem} data-active={step === 1} aria-current={step === 1 ? "step" : undefined}>
                <button type="button" disabled={!graphicalReady} onClick={next}>
                  <span>2</span>
                  {t("quickReview")}
                </button>
              </li>
            </ol>
            <div className={styles.combinedAlternatives}>
              <button type="button" onClick={onHttp}>{t("guidedTitle")}</button>
              <button type="button" onClick={onAdvanced}>{t("quickOther")}</button>
            </div>
          </div>
          <div ref={graphicalBody} className={styles.combinedBody}>
            <h4 ref={graphicalHeading} tabIndex={-1} className={step === 0 ? "sr-only" : styles.combinedHeading}>
              {step === 0 ? t("combinedTitle") : t("quickReview")}
            </h4>
            {step === 0 ? (
              <div className="space-y-5">
                <CombinedTestForm value={combined} onChange={setCombined} namespace={namespace} discovery={discovery} destination={destination} />
                {environmentOptions}
                {datasetOptions}
                {inlineOptions}
                {s3Options}
              </div>
            ) : (
              <div className={styles.reviewStack}>
                <div className={styles.reviewBanner}>
                  <Server size={18} aria-hidden="true" />
                  <div>
                    <strong>{selectedCluster?.name || clusterId} / {namespace}</strong>
                    <p>{t("combinedSelectedCount", { count: combined.actions.length })} · 1 × {t("wizardRunner")}</p>
                  </div>
                </div>
                {combined.actions.includes("http") && <section className={styles.panel} data-accent="load">
                  <strong>{t(actionLabels.http)}</strong>
                  <p className="break-all">{combined.url}</p>
                  <p>{combined.stages?.map(stage => stage.duration + " → " + stage.target + " VUs").join(" · ")}</p>
                </section>}
                {podTargets.map(({ action, settings, count }) => <section className={styles.panel} data-accent="chaos" key={action}>
                  <strong>{t(actionLabels[action])}</strong>
                  <p className="break-all">
                    <bdi>{settings.labelKey}={settings.labelValue}</bdi> · {t("combinedPodMatches", { count })}
                  </p>
                  {action === "pod_kill"
                    ? <p>{t("combinedStart")} · {settings.killStart} s · {t("combinedPodCount")} · {settings.podCount}</p>
                    : <>
                      <p>{settings.latencyStart}–{settings.latencyStart + settings.latencyDuration} s · {t("combinedPort")} · {settings.port}</p>
                      <p>{action === "network_latency" ? t("combinedDelay") + " · " + settings.latencyMs + " ms"
                        : t("faultCode") + " · " + settings.errorCode + " · " + (action === "network_outage" ? 100 : settings.errorRate) + "%"}</p>
                    </>}
                </section>)}
                {reviewSettings}
                {reviewData}
                {scriptReview}
              </div>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
          <footer className={styles.combinedFooter}>
            <button className={styles.combinedBack} type="button" onClick={step ? () => showGraphicalStep(0) : onClose}>
              {step ? copy.back : copy.cancel}
            </button>
            <p className={styles.combinedIssue} data-ready={graphicalReady} role="status">
              {loading ? copy.loading : graphicalReady ? t("combinedReadyToLaunch", { count: combined.actions.length }) : graphicalIssue}
            </p>
            <button type="button" className={styles.combinedPrimary} disabled={!graphicalReady || s3Checking}
              onClick={step ? submit : next}>{step ? copy.launchNow : t("quickReview")}</button>
          </footer>
        </div>
      </Modal> : simple ? !preflightOpen && <SimpleTestSteps
        value={guided} onChange={setGuided} review={step === 1} goal={goalEnabled} onGoal={setGoalEnabled}
        destinations={destinations} clusters={clusters} cluster={clusterId} namespace={namespace}
        onDestination={(cluster, ns) => { setServiceAccount(""); setClusterId(cluster); setNamespace(ns); }}
        loading={loading || s3Checking} error={error} onBack={() => showConfiguration()} onClose={onClose}
        onAdvanced={onAdvanced} onReview={() => {
          const issue = validateConfiguration();
          setError(issue?.[1] ?? "");
          if (!issue) { setName(new URL(guided.url).hostname); setStep(1); }
        }}
        onLaunch={submit} configureDetails={<>{environmentOptions}{datasetOptions}{inlineOptions}{s3Options}</>} reviewDetails={<>{reviewSettings}{reviewData}{scriptReview}</>}
      /> : <Modal
        open={open && !preflightOpen}
        onClose={onClose}
        title={copy.newTest}
        subtitle={`${step + 1} / ${steps.length} · ${steps[step].label}`}
        maxWidthClassName="max-w-[1536px]"
        className={styles.wizard}
        contained
      >
        <div
          className="flex h-full min-h-0 flex-col gap-4"
          dir={lang === "he" ? "rtl" : "ltr"}
        >
          <ol
            className="grid shrink-0 grid-cols-2 gap-2"
            aria-label={copy.newTest}
          >
            {steps.map((item, index) => {
              const Icon = item.icon;
              const selected = index === step;
              const complete = index < step;
              return (
                <li
                  key={item.label}
                  className={`rounded-xl border transition-all duration-300 ${
                    selected
                      ? "border-purple-500/50 bg-purple-500/10 text-purple-200"
                      : complete
                        ? "border-emerald-500/25 bg-emerald-500/5 text-emerald-400 hover:border-emerald-500/40 hover:bg-emerald-500/10"
                        : "border-slate-800 text-slate-500 hover:border-slate-700 hover:bg-slate-800/20"
                  }`}
                  aria-current={selected ? "step" : undefined}
                >
                  <button
                    type="button"
                    onClick={() => { if (index !== step) { if (index === 0) { setError(""); showConfiguration(); } else next(); } }}
                    className="w-full h-full px-2 py-2 text-center focus-visible:outline focus-visible:outline-2 cursor-pointer"
                  >
                    <Icon className="w-4 h-4 mx-auto mb-1" aria-hidden="true" />
                    <span className="text-[10px] font-medium">{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>

          {error && (
            <div
              role="alert"
              className="shrink-0 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-xs text-red-300"
            >
              {error}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button type="button" onClick={restoreDraft} disabled={loading} className="text-purple-300 disabled:opacity-50">{t("guidedRestore")}</button>
            {guidedMode && <button type="button" onClick={saveDraft} className="text-purple-300">{t("guidedSave")}</button>}
            {draftNotice && <span role="status">{draftNotice}</span>}
          </div>
          {guidedMode && <p className="text-[11px] text-slate-400">{t("guidedDraftHint")}</p>}
          {loading && step === 0 ? (
            <div className="min-h-0 flex-1 overflow-y-auto py-16 text-center text-sm text-slate-400">
              {copy.loading}
            </div>
          ) : (
            <div
              ref={graphicalBody}
              className="min-h-0 flex-1 space-y-7 overflow-y-auto pe-2"
            >
              <h3 ref={graphicalHeading} tabIndex={-1} className="sr-only">{steps[step].label}</h3>
              {step === 0 && <nav aria-label={steps[0].label} className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                {configurationSections.map((label, index) => (
                  <button key={label} type="button" className="underline underline-offset-4" onClick={() => showConfiguration(index)}>{label}</button>
                ))}
              </nav>}
              {step === 0 && (
                <div ref={node => { configSections.current[0] = node; }} tabIndex={-1} className="space-y-7">
                  <section aria-labelledby="load-category"><h3 id="load-category" className="mb-3 text-lg font-semibold">{t("wizardLoad")}</h3><p className="mb-3 text-xs text-slate-400">{t("wizardLoadHint")}</p><div className={`${styles.templateGrid} grid sm:grid-cols-2 lg:grid-cols-3 gap-3`}>
                  {templates.filter(template => !/aws|chaos/i.test(template.name)).map((template) => (
                    <button key={template.id} type="button" onClick={() => applyTemplate(template)} className={`${styles.templateCard} text-left rounded-2xl border p-4 transition ${templateId === template.id ? "border-purple-500/60 bg-purple-500/10" : "border-slate-800 bg-slate-950/30 hover:border-slate-700"}`} aria-pressed={templateId === template.id}>
                      <strong className="text-sm text-slate-100">{template.name.replace(/^xk6-/, "").replaceAll("-", " ")}</strong><p className="mt-2 text-xs text-slate-400">{template.parallelism} × {t("wizardRunner")} · {template.cpu_limit} · {template.mem_limit}</p>
                    </button>
                  ))}
                  <button type="button" aria-pressed={combinedMode} className={styles.entry} onClick={() => {
                    allowAutoTemplateRef.current = false; setCombinedMode(true); setGuidedMode(false); setTemplateId("combined"); setName("combined-test"); setParallelism(1); setLaunchKind("job"); setImage(""); setThresholds([]); setSelectedActions([]); setDatasetFiles([]); setEnvVars([]); configSections.current[1]?.focus();
                  }}><Layers3 size={24} /><strong>{t("combinedTitle")}</strong><span>{t("combinedHint")}</span><span className="mt-3 font-mono">HTTP · pod_kill · network_latency</span></button>
                  <button type="button" aria-pressed={guidedMode} onClick={() => {
                    allowAutoTemplateRef.current = false; setGuidedMode(true); setCombinedMode(false); setTemplateId("guided-http"); setName("http-test"); setParallelism(1); setThresholds([]); setSelectedActions([]); setDatasetFiles([]); setEnvVars([]); configSections.current[1]?.focus();
                  }} className={styles.entry}>
                    <strong className="block text-sm">{t("guidedStart")}</strong><span className="mt-2 block text-xs text-slate-400">{t("guidedHint")}</span>
                  </button>
                  </div></section>
                  <section aria-labelledby="chaos-category"><h3 id="chaos-category" className="mb-3 text-lg font-semibold">{t("wizardChaos")}</h3><p className="mb-3 text-xs text-slate-400">{chaosChoices.map(([, key]) => t(key)).join(" · ")}</p><div className={`${styles.templateGrid} grid sm:grid-cols-2 lg:grid-cols-3 gap-3`}>
                  {templates.filter(template => /chaos/i.test(template.name)).map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      onClick={() => applyTemplate(template)}
                      className={`${styles.templateCard} text-left rounded-2xl border p-4 transition ${templateId === template.id ? "border-purple-500/60 bg-purple-500/10" : "border-slate-800 bg-slate-950/30 hover:border-slate-700"}`}
                      aria-pressed={templateId === template.id}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-100">
                          {template.name}
                        </span>
                        <span className="text-[9px] uppercase text-slate-500">
                          {template.template_type}
                        </span>
                      </div>
                      <p className="mt-2 text-[11px] text-slate-400">
                        {template.parallelism} × {t("wizardRunner")} · {template.cpu_limit} ·{" "}
                        {template.mem_limit}
                      </p>
                    </button>
                  ))}
                  {chaosChoices.map(([chaosAction, title]) => <button key={chaosAction} type="button" className={styles.entry} onClick={() => {
                    allowAutoTemplateRef.current = false; setCombinedMode(true); setGuidedMode(false); setCombined({ ...defaultCombinedTest, stages: startingStages, vus: 1, duration: 30, latencyDuration: 10, actions: [chaosAction] }); setTemplateId(`chaos-${chaosAction}`); setName(`chaos-${chaosAction.replaceAll("_", "-")}`); setParallelism(1); setLaunchKind("job"); setImage(""); setThresholds([]); setSelectedActions([]); setDatasetFiles([]); setEnvVars([]); configSections.current[1]?.focus();
                  }}><strong>{t(title)}</strong><span>{chaosAction === "request_loss" || chaosAction === "network_outage" ? t("wizardSimulated") : t("wizardConfigure")}</span></button>)}
                  </div></section>
                  <section aria-labelledby="aws-category"><h3 id="aws-category" className="mb-3 text-lg font-semibold">{t("wizardAws")}</h3><p className="mb-3 text-xs text-slate-400">S3 · SQS · Lambda · Kinesis · KMS · Secrets Manager</p><div className={`${styles.templateGrid} grid sm:grid-cols-2 lg:grid-cols-3 gap-3`}>
                    {templates.filter(template => /aws/i.test(template.name)).map(template => <button key={template.id} type="button" onClick={() => applyTemplate(template)} className={`${styles.templateCard} text-left rounded-2xl border p-4 transition ${templateId === template.id ? "border-purple-500/60 bg-purple-500/10" : "border-slate-800 bg-slate-950/30 hover:border-slate-700"}`} aria-pressed={templateId === template.id}><strong className="text-sm text-slate-100">{template.name.replace(/^xk6-aws-/, "").replaceAll("-", " ")}</strong><p className="mt-2 text-xs text-slate-400">{template.parallelism} × {t("wizardRunner")} · {template.cpu_limit} · {template.mem_limit}</p></button>)}
                  </div></section>
                </div>
              )}

              {step === 0 && (
                <div ref={node => { configSections.current[1] = node; }} tabIndex={-1} className="grid md:grid-cols-2 gap-5 max-w-3xl">
                  <label className="space-y-2 text-xs text-slate-400" htmlFor="k6-wizard-cluster">
                    <span>{copy.cluster}</span>
                    <select
                      id="k6-wizard-cluster"
                      value={clusterId}
                      onChange={(event) => {
                        setClusterId(event.target.value);
                        setServiceAccount("");
                      }}
                      disabled={clusters.length === 0}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200 disabled:opacity-50"
                    >
                      {clusters.length === 0 ? (
                        <option value="">{copy.required}</option>
                      ) : (
                        clusters.map((cluster) => (
                          <option key={cluster.id} value={cluster.id}>
                            {cluster.name}
                            {cluster.k6_operator_installed === false
                              ? " (k6 operator missing)"
                              : ""}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <label className="space-y-2 text-xs text-slate-400" htmlFor="k6-wizard-namespace">
                    <span>{copy.namespace}</span>
                    <select
                      id="k6-wizard-namespace"
                      value={namespace}
                      onChange={(event) => {
                        setNamespace(event.target.value);
                        setServiceAccount("");
                      }}
                      disabled={!clusterId || namespaces.length === 0}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200 disabled:opacity-50"
                    >
                      {!clusterId || namespaces.length === 0 ? (
                        <option value="">
                          {!clusterId ? copy.cluster : copy.namespace}
                        </option>
                      ) : (
                        namespaces.map((item) => (
                          <option key={item} value={item}>
                            {item}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <label className="space-y-2 text-xs text-slate-400" htmlFor="k6-wizard-service-account">
                    <span>{copy.serviceAccount}</span>
                    <select
                      id="k6-wizard-service-account"
                      value={serviceAccount}
                      onChange={(event) => setServiceAccount(event.target.value)}
                      disabled={!clusterId || !namespace}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200 disabled:opacity-50"
                    >
                      <option value="">{copy.defaultServiceAccount}</option>
                      {serviceAccountsLoading ? (
                        <option value="" disabled>{copy.serviceAccountsLoading}</option>
                      ) : serviceAccountsError ? (
                        <option value="" disabled>{copy.serviceAccountsLoadError}</option>
                      ) : serviceAccounts.length > 0 ? (
                        serviceAccounts.map((account) => (
                          <option key={account} value={account}>{account}</option>
                        ))
                      ) : (
                        <option value="" disabled>{copy.serviceAccountsEmpty}</option>
                      )}
                    </select>
                  </label>
                  <label className="space-y-2 text-xs text-slate-400 md:col-span-2">
                    <span>{copy.name}</span>
                    <input
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200"
                    />
                  </label>
                </div>
              )}

              {step === 0 && (
                <div ref={node => { configSections.current[2] = node; }} tabIndex={-1} className="space-y-4 min-h-0">
                  {(guidedMode || combinedMode) && <div className={combinedMode ? undefined : styles.scriptWorkspace}>
                    {guidedMode && <pre className="max-h-[68vh] overflow-auto rounded-xl bg-slate-950 p-4 text-xs" aria-label={copy.script}>{prepared.script}</pre>}
                    <div>
                      {guidedMode && <GuidedHTTPForm value={guided} onChange={setGuided} />}
                      {combinedMode && <CombinedTestForm value={combined} discovery={discovery} namespace={namespace} onChange={value => { setCombined(value); if (hasChaos(value)) setParallelism(1); }} />}
                    </div>
                  </div>}
                  {!guidedMode && !combinedMode && <>
                  <div className={`${styles.scriptWorkspace} ${styles.manualScriptWorkspace}`}>
                  <section className={`${styles.optionsPanel} rounded-2xl border border-slate-200 bg-slate-50/80 p-4 shadow-sm dark:border-slate-800 dark:bg-slate-950/30`} aria-labelledby="k6-test-actions-title">
                    <div className="mb-3 flex items-start gap-2.5">
                      <span className="mt-0.5 rounded-lg bg-purple-100 p-1.5 text-purple-700 dark:bg-purple-500/10 dark:text-purple-300">
                        <SquareCheckBig className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div>
                        <h3 id="k6-test-actions-title" className="text-sm font-semibold text-slate-800 dark:text-slate-100">{copy.actionsTitle}</h3>
                        <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{copy.actionsDescription}</p>
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {testActions.map((testAction) => {
                        const checked = selectedActions.includes(testAction.id);
                        return (
                          <label key={testAction.id} className={`${styles.actionOption} group flex cursor-pointer gap-2 rounded-xl border p-2.5 transition ${checked ? "border-purple-500 bg-purple-50 shadow-sm dark:border-purple-500/60 dark:bg-purple-500/10" : "border-slate-200 bg-white hover:border-purple-300 hover:bg-purple-50/50 dark:border-slate-800 dark:bg-slate-950/30 dark:hover:border-slate-700 dark:hover:bg-slate-900/60"}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleTestAction(testAction)}
                              className="mt-0.5 h-4 w-4 shrink-0 accent-purple-600"
                            />
                            <span>
                              <span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">{testAction.title}</span>
                              <span className="mt-1 block text-[11px] leading-4 text-slate-600 dark:text-slate-400">{testAction.description}</span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    {selectedActions.length > 0 && (
                      <div className="mt-4 rounded-xl border border-purple-200 bg-purple-50/70 p-3.5 dark:border-purple-500/20 dark:bg-purple-500/5" aria-labelledby="k6-action-definitions-title">
                        <div className="mb-3 flex items-center justify-between gap-3">
                          <div>
                            <h3 id="k6-action-definitions-title" className="text-xs font-semibold text-purple-900 dark:text-purple-200">{copy.actionsConfigTitle}</h3>
                            <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">{copy.actionsConfigDescription}</p>
                          </div>
                          <span className="shrink-0 rounded-full bg-white px-2 py-1 text-[10px] font-semibold text-purple-700 shadow-sm dark:bg-purple-500/10 dark:text-purple-300">{selectedActions.length} {copy.actionsSelected}</span>
                        </div>
                        <div className="space-y-3">
                          {testActions.filter((testAction) => selectedActions.includes(testAction.id)).map((testAction) => (
                            <fieldset key={testAction.id} className="rounded-lg border border-purple-200/80 bg-white/80 px-3 pb-3 pt-2 dark:border-purple-500/15 dark:bg-slate-950/20">
                              <legend className="px-1 text-xs font-semibold text-slate-800 dark:text-slate-200">{testAction.title}</legend>
                              <div className="flex flex-wrap gap-3">
                                {testAction.definitions.map((definition) => {
                                  const inputId = `k6-action-${testAction.id}-${definition.key.toLowerCase()}`;
                                  const value = envVars.find((item) => item.key === definition.key)?.value || "";
                                  return (
                                    <label key={definition.key} htmlFor={inputId} className="min-w-48 flex-1 space-y-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                      <span>{definition.key}</span>
                                      <input
                                        id={inputId}
                                        type={definition.secret ? "password" : "text"}
                                        value={value}
                                        placeholder={copy.actionValuePlaceholder}
                                        onChange={(event) => setEnvVarValue(definition.key, event.target.value)}
                                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-purple-500 focus:outline-none focus:ring-2 focus:ring-purple-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-600"
                                      />
                                    </label>
                                  );
                                })}
                              </div>
                            </fieldset>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                  <K6ScriptEditor
                    script={script}
                    onChange={setScript}
                    editorKey={templateId || "new-test"}
                    label={copy.manualEditor}
                    layout="stack"
                    height="460px"
                  />
                  </div>
                  </>}
                  {prepared.error && <p role="alert" className="text-red-300">{prepared.error}</p>}
                  {environmentOptions}

                </div>
              )}

              {step === 0 && (
                <div ref={node => { configSections.current[3] = node; }} tabIndex={-1} className="space-y-5 max-w-3xl">
                  {!advancedMode && (
                    <p className="rounded-xl border border-slate-800 bg-slate-950/30 p-4 text-xs text-slate-400">
                      {copy.advancedHelp}
                    </p>
                  )}
                  {composedChaos && <p className={styles.notice}>{t("combinedSingleRunner")}</p>}
                  <div className="grid md:grid-cols-2 gap-4">
                    <label className="space-y-2 text-xs text-slate-400">
                      <span>{copy.parallelism}</span>
                      <input
                        type="number"
                        min={1}
                        value={parallelism}
                        disabled={composedChaos}
                        onChange={(event) =>
                          setParallelism(Math.max(1, Number(event.target.value)))
                        }
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200"
                      />
                    </label>
                    <label className="space-y-2 text-xs text-slate-400">
                      <span>{copy.image}</span>
                      <input
                        value={image}
                        onChange={(event) => setImage(event.target.value)}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 font-mono text-slate-200"
                      />
                    </label>
                    <label className="space-y-2 text-xs text-slate-400">
                      <span>{copy.cpu}</span>
                      <input
                        value={cpu}
                        onChange={(event) => setCpu(event.target.value)}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200"
                      />
                    </label>
                    <label className="space-y-2 text-xs text-slate-400">
                      <span>{copy.memory}</span>
                      <input
                        value={memory}
                        onChange={(event) => setMemory(event.target.value)}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200"
                      />
                    </label>
                    {defaults.use_output && <label className="flex items-center gap-2 text-xs text-slate-400 md:col-span-2">
                      <input type="checkbox" checked={useDefaultOutput} onChange={(event) => setUseDefaultOutput(event.target.checked)} />
                      {copy.useDefaultOutput}
                    </label>}
                    <label className="space-y-2 text-xs text-slate-400 md:col-span-2">
                      <span>{copy.output}</span>
                      <input
                        value={output}
                        onChange={(event) => setOutput(event.target.value)}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 font-mono text-slate-200"
                      />
                    </label>

                    {datasetOptions}
                    <div className="md:col-span-2">{inlineOptions}</div>
                    <div className="md:col-span-2">{s3Options}</div>

                    {/* K6 Thresholds Editor Section */}
                    <div className="md:col-span-2 space-y-4 pt-4 border-t border-slate-800/80">
                      <span className="text-xs font-bold text-slate-300 uppercase tracking-wider block">
                        {t("wizardThresholdEditor")}
                      </span>

                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 bg-slate-950/40 p-3 rounded-2xl border border-slate-850">
                        <div className="space-y-1">
                          <label htmlFor="threshold-metric" className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">{t("wizardMetric")}</label>
                          <select
                            id="threshold-metric"
                            value={thresholdMetric}
                            onChange={(event) => setThresholdMetric(event.target.value as keyof typeof thresholdTargetLabels)}
                            className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-purple-500/50 cursor-pointer"
                          >
                            <option value="http_req_duration">http_req_duration (p95 ms)</option>
                            <option value="http_req_failed">http_req_failed</option>
                            <option value="http_reqs">http_reqs</option>
                            <option value="vus">vus</option>
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label htmlFor="threshold-comparator" className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">{t("wizardComparator")}</label>
                          <select
                            id="threshold-comparator"
                            className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-purple-500/50 cursor-pointer"
                          >
                            <option value="&lt;">&lt;</option>
                            <option value="&gt;">&gt;</option>
                            <option value="&lt;=">&lt;=</option>
                            <option value="&gt;=">&gt;=</option>
                            <option value="==">==</option>
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label htmlFor="threshold-value" className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">{t(thresholdTargetLabels[thresholdMetric])}</label>
                          <input
                            id="threshold-value"
                            type="number"
                            placeholder={thresholdMetric === "http_req_failed" ? "0.01" : "500"}
                            className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-purple-500/50"
                          />
                        </div>

                        <div className="flex items-end">
                          <button
                            type="button"
                            onClick={() => {
                              const metricEl = document.getElementById('threshold-metric') as HTMLSelectElement;
                              const compEl = document.getElementById('threshold-comparator') as HTMLSelectElement;
                              const valEl = document.getElementById('threshold-value') as HTMLInputElement;
                              if (metricEl && compEl && valEl && valEl.value) {
                                const metric = metricEl.value;
                                const comparator = compEl.value;
                                const value = Number(valEl.value);
                                setThresholds(prev => [...prev, { metric, comparator, value }]);
                                valEl.value = '';
                              }
                            }}
                            className="w-full py-1.5 bg-purple-600 hover:bg-purple-500 text-white rounded-xl text-xs font-semibold cursor-pointer transition border border-purple-500/20"
                          >
                            {t("wizardAddRule")}
                          </button>
                        </div>
                      </div>

                      {thresholds.length > 0 && (
                        <div className="space-y-2">
                          {thresholds.map((threshold, idx) => (
                            <div key={idx} className="flex justify-between items-center bg-slate-950/20 px-4 py-2 rounded-xl border border-slate-850/60">
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] font-bold text-purple-400 font-mono uppercase bg-purple-500/5 border border-purple-500/10 px-1.5 py-0.5 rounded">
                                  {threshold.metric}
                                </span>
                                <span className="font-mono text-slate-300 text-xs">
                                  {threshold.comparator} {threshold.value}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setThresholds(prev => prev.filter((_, i) => i !== idx))}
                                className="text-[10px] text-red-400 hover:text-red-300 font-semibold cursor-pointer"
                              >
                                {t("delete")}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {step === 0 && (
                <div ref={node => { configSections.current[4] = node; }} tabIndex={-1} className="space-y-6 max-w-3xl">
                  <div className="grid sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setAction("now")}
                      aria-pressed={action === "now"}
                      className={`rounded-2xl border p-4 text-left ${action === "now" ? "border-purple-500/60 bg-purple-500/10" : "border-slate-800"}`}
                    >
                      <Play className="mb-2 h-5 w-5 text-purple-400" />
                      <span className="text-sm font-semibold">
                        {copy.launchNow}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAction("schedule")}
                      aria-pressed={action === "schedule"}
                      className={`rounded-2xl border p-4 text-left ${action === "schedule" ? "border-purple-500/60 bg-purple-500/10" : "border-slate-800"}`}
                    >
                      <CalendarClock className="mb-2 h-5 w-5 text-purple-400" />
                      <span className="text-sm font-semibold">{copy.plan}</span>
                    </button>
                  </div>
                  {action === "now" ? (
                    advancedMode && (
                      <label className="block max-w-xs space-y-2 text-xs text-slate-400">
                        <span>{copy.executionType}</span>
                        <select
                          value={launchKind}
                          onChange={(event) =>
                            setLaunchKind(event.target.value as LaunchKind)
                          }
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-slate-200"
                        >
                          <option value="testrun">TestRun</option>
                          <option value="job">Job</option>
                        </select>
                      </label>
                    )
                  ) : (
                    <div className="space-y-4">
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            "daily",
                            "weekly",
                            "monthly",
                            "custom",
                          ] as SchedulePreset[]
                        ).map((item) => (
                          <button
                            key={item}
                            type="button"
                            onClick={() => setPreset(item)}
                            className={`rounded-xl border px-3 py-2 text-xs ${preset === item ? "border-purple-500/60 bg-purple-500/10 text-purple-200" : "border-slate-800 text-slate-400"}`}
                          >
                            {copy[item === "custom" ? "customCron" : item]}
                          </button>
                        ))}
                      </div>
                      {preset !== "custom" && (
                        <div className="flex flex-wrap gap-4">
                          <label className="space-y-2 text-xs text-slate-400">
                            <span>{t("wizardScheduleHour")}</span>
                            <input
                              type="number"
                              min={0}
                              max={23}
                              value={hour}
                              onChange={(event) => setHour(event.target.value)}
                              className="block w-24 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-slate-200"
                            />
                          </label>
                          {preset === "weekly" && (
                            <label className="space-y-2 text-xs text-slate-400">
                              <span>{t("wizardScheduleWeekday")}</span>
                              <input
                                type="number"
                                min={0}
                                max={6}
                                value={weekDay}
                                onChange={(event) =>
                                  setWeekDay(event.target.value)
                                }
                                className="block w-24 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-slate-200"
                              />
                            </label>
                          )}
                          {preset === "monthly" && (
                            <label className="space-y-2 text-xs text-slate-400">
                              <span>{t("wizardScheduleMonthDay")}</span>
                              <input
                                type="number"
                                min={1}
                                max={31}
                                value={monthDay}
                                onChange={(event) =>
                                  setMonthDay(event.target.value)
                                }
                                className="block w-24 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-slate-200"
                              />
                            </label>
                          )}
                        </div>
                      )}
                      <label className="block space-y-2 text-xs text-slate-400">
                        <span>{copy.cron}</span>
                        <input
                          value={preset === "custom" ? customCron : cron}
                          onChange={(event) => {
                            setPreset("custom");
                            setCustomCron(event.target.value);
                          }}
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 font-mono text-slate-200"
                        />
                      </label>
                      <div className="rounded-2xl border border-slate-800 bg-slate-950/30 p-4">
                        <p className="text-xs font-semibold text-slate-300">
                          {copy.upcoming}
                        </p>
                        <p className="mt-1 text-[10px] text-slate-500">
                          {copy.timezone}: {timezone}
                        </p>
                        <ul className="mt-3 space-y-1 text-xs text-slate-400">
                          {occurrences.map((date) => (
                            <li key={date.toISOString()}>
                              {date.toLocaleString(lang)}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {step === 1 && (
                <div className="grid lg:grid-cols-2 gap-6">
                  <div>{reviewSettings}</div>
                  <div className="min-w-0 space-y-4">{reviewData}{scriptReview}</div>
                </div>
              )}
            </div>
          )}

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-800 bg-slate-900 pt-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-800 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                {copy.cancel}
              </button>
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    showConfiguration();
                  }}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-800 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  <ChevronLeft className="h-4 w-4" />
                  {copy.back}
                </button>
              )}
            </div>
            {step === 0 ? (
              <button
                type="button"
                onClick={next}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 to-pink-500 px-5 py-2 text-xs font-semibold text-white"
              >
                {copy.continue}
                <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={loading || s3Checking}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 to-pink-500 px-5 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {copy.confirm}
              </button>
            )}
          </div>
        </div>
      </Modal>}
      <PreflightPanel
        open={preflightOpen}
        onClose={() => setPreflightOpen(false)}
        subjectType={action === "schedule" ? "schedule_create" : "test_launch"}
        subjectRef={resourceName}
        clusterId={clusterId}
        namespace={namespace}
        environment="kubernetes"
        payload={buildWizardWorkload(draft)}
        onProceed={create}
      />
    </>
  );
}
