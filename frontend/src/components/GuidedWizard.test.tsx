import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { supplementalStrings } from "@/i18n/strings";
import K6TestWizard from "./K6TestWizard";

const apiMock = vi.hoisted(() => ({
  getClusters: vi.fn(),
  getTemplates: vi.fn(),
  getRunDefaults: vi.fn(),
  getNamespaces: vi.fn(),
  getServiceAccounts: vi.fn(),
  listPods: vi.fn(),
  listFiles: vi.fn(),
  getTestPayloadCapabilities: vi.fn(),
  resolveClusterImage: vi.fn(),
  createCRD: vi.fn(),
}));
vi.mock("@/services/api", () => ({ api: apiMock }));
vi.mock("@/components/PreferencesContext", () => ({
  usePreferences: () => ({
    lang: "fr",
    t: (key: string, params?: Record<string, string | number>) => {
      let text: string = supplementalStrings.fr[key as keyof typeof supplementalStrings.fr] || key;
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          text = text.replace(`{${k}}`, String(v));
        }
      }
      return text;
    },
  }),
}));
vi.mock("@/components/K6ScriptEditor", () => ({ default: () => null }));
vi.mock("@/components/guardian/PreflightPanel", () => ({
  default: ({ open, onProceed }: { open: boolean; onProceed: (id: string) => void }) =>
    open ? <button onClick={() => onProceed("validation-test")}>Valider le lancement</button> : null,
}));

afterEach(cleanup);
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  });
  localStorage.clear();
  localStorage.setItem("username", "alice");
  localStorage.setItem("active_workspace_id", "default");
  vi.clearAllMocks();
  apiMock.getClusters.mockResolvedValue([{ id: "c1", name: "Cluster A", k6_operator_installed: true }]);
  apiMock.getTemplates.mockResolvedValue([]);
  apiMock.getNamespaces.mockResolvedValue(["qa"]);
  apiMock.getServiceAccounts.mockResolvedValue([]);
  apiMock.listPods.mockResolvedValue([
    { namespace: "qa", name: "checkout-api-1", status: "Running", labels: { app: "checkout" }, ports: [8080] },
    { namespace: "qa", name: "checkout-api-2", status: "Running", labels: { app: "checkout" }, ports: [8080] },
    { namespace: "qa", name: "catalog-svc-1", status: "Running", labels: { app: "catalog" }, ports: [80] },
  ]);
  apiMock.listFiles.mockResolvedValue([]);
  apiMock.getTestPayloadCapabilities.mockResolvedValue({});
  apiMock.getRunDefaults.mockResolvedValue({
    env_vars: [],
    output_args: "",
    use_output: false,
    use_image: false,
    image_url: "",
  });
  apiMock.resolveClusterImage.mockImplementation(async (_id: string, image: string) => image);
  apiMock.createCRD.mockImplementation(async (_id: string, _ns: string, body: { name: string }) => ({
    metadata: { name: body.name },
  }));
});

async function startAdvancedGuided() {
  fireEvent.click(await screen.findByRole("button", { name: "Autres types de tests" }));
  fireEvent.click(await screen.findByRole("button", { name: /Créer un test HTTP/ }));
  await waitFor(() => expect((screen.getByLabelText("Namespace") as HTMLSelectElement).value).toBe("qa"));
}

it("launches a guided request with thresholds, telemetry tags and Secret references after Guardian", async () => {
  const created = vi.fn();
  render(<K6TestWizard open advancedMode={false} onClose={() => {}} onCreated={created} />);
  await startAdvancedGuided();
  fireEvent.change(screen.getByLabelText("URL cible"), { target: { value: "https://example.test/api" } });
  fireEvent.change(screen.getByLabelText("Authentification"), { target: { value: "bearer" } });
  fireEvent.change(screen.getByLabelText("Nom du Secret"), { target: { value: "api-auth" } });
  fireEvent.change(screen.getByLabelText("Utilisateurs virtuels"), { target: { value: "25" } });
  fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
  const editor = screen.getByLabelText("Script k6") as HTMLTextAreaElement;
  const reviewedScript = editor.value + "\n// Reviewed in the wizard\n";
  fireEvent.change(editor, { target: { value: reviewedScript } });
  expect(apiMock.createCRD).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmer" }));
  fireEvent.click(await screen.findByRole("button", { name: "Valider le lancement" }));
  await waitFor(() => expect(created).toHaveBeenCalledOnce());
  const [cluster, namespace, payload] = apiMock.createCRD.mock.calls[0];
  expect(cluster).toBe("c1");
  expect(namespace).toBe("qa");
  expect(payload.validation_run_id).toBe("validation-test");
  expect(payload.scriptContent).toBe(reviewedScript);
  expect(payload.scriptContent).toContain('"vus": 25');
  expect(payload.scriptContent).toContain("p(95)<500");
  expect(payload.scriptContent).toContain('"cluster": "c1"');
  expect(payload.spec.runner.env).toContainEqual({
    name: "STRATOS_BEARER_TOKEN",
    valueFrom: { secretKeyRef: { name: "api-auth", key: "token" } },
  });
  expect(payload.name).toMatch(/^http-test-/);
});

it("restores a guided draft and rejects an invalid target before proceeding", async () => {
  const props = { open: true, advancedMode: false, onClose: () => {}, onCreated: () => {} };
  const view = render(<K6TestWizard {...props} />);
  await startAdvancedGuided();
  fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
  expect(screen.getByRole("alert").textContent).toContain("Vérifiez l’URL");
  fireEvent.change(screen.getByLabelText("URL cible"), {
    target: { value: "https://example.test/api?token=private" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer le brouillon" }));
  view.unmount();
  render(<K6TestWizard {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Autres types de tests" }));
  await screen.findByRole("button", { name: /Créer un test HTTP/ });
  fireEvent.click(screen.getByRole("button", { name: "Reprendre le brouillon" }));
  await waitFor(() => expect((screen.getByLabelText("Namespace") as HTMLSelectElement).value).toBe("qa"));
  expect((screen.getByLabelText("URL cible") as HTMLInputElement).value).toBe("https://example.test/api");
});

it("composes HTTP load graph with per-action EKS pod label discovery and launches after Guardian", async () => {
  const created = vi.fn();
  render(<K6TestWizard open advancedMode={false} onClose={() => {}} onCreated={created} />);

  // First window opens directly in graphical combined mode without raw code
  const dialog = await screen.findByRole("dialog", { name: "Nouveau test" });
  expect(dialog.querySelector("pre")).toBeNull();
  await waitFor(() => expect(apiMock.listPods).toHaveBeenCalledWith("c1", "qa"));

  // Fill URL in the graphical Load Test section
  fireEvent.change(screen.getByLabelText("URL cible"), {
    target: { value: "https://example.test/health" },
  });

  // Check Pod kill and Network latency -> each gets its own bottom configuration card
  fireEvent.click(screen.getByRole("checkbox", { name: "Arrêt de pods" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Latence réseau" }));

  const podKillGroup = screen.getByRole("group", { name: "Arrêt de pods" });
  fireEvent.change(within(podKillGroup).getByLabelText("Clé du label des pods"), {
    target: { value: "app" },
  });
  fireEvent.change(within(podKillGroup).getByLabelText("Valeur du label des pods"), {
    target: { value: "checkout" },
  });
  expect(within(podKillGroup).getByText("checkout-api-1")).toBeTruthy();

  const latencyGroup = screen.getByRole("group", { name: "Latence réseau" });
  fireEvent.change(within(latencyGroup).getByLabelText("Clé du label des pods"), {
    target: { value: "app" },
  });
  fireEvent.change(within(latencyGroup).getByLabelText("Valeur du label des pods"), {
    target: { value: "catalog" },
  });

  // Review and launch -> Guardian -> createCRD
  const reviewBtn = screen.getAllByRole("button", { name: "Vérifier et lancer" }).pop()!;
  fireEvent.click(reviewBtn);
  fireEvent.click(await screen.findByRole("button", { name: "Lancer maintenant" }));
  expect(apiMock.createCRD).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Valider le lancement" }));

  await waitFor(() => expect(created).toHaveBeenCalledOnce());
  const [cluster, namespace, payload] = apiMock.createCRD.mock.calls[0];
  expect([cluster, namespace, payload.resource_kind, payload.spec.parallelism]).toEqual([
    "c1",
    "qa",
    "job",
    1,
  ]);
  expect(payload.scriptContent).toContain('"network_latency":');
  expect(payload.scriptContent).toContain('"pod_kill":');
  expect(payload.scriptContent).toContain('"http":');
  expect(payload.scriptContent).toContain('"namespace":"qa","select":{"labels":{"app":"checkout"}}');
  expect(payload.scriptContent).toContain('"namespace":"qa","select":{"labels":{"app":"catalog"}}');
  expect(payload.validation_run_id).toBe("validation-test");
  expect(payload.spec.script.configMap.name).toBe(`cm-${payload.name}`);
  expect(payload.spec.runner.env).toContainEqual({
    name: "STRATOS_RUN_ID",
    valueFrom: { fieldRef: { fieldPath: "metadata.labels['job-name']" } },
  });
});
