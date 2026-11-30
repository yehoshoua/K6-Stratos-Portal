import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import K6TestWizard, { extractEnvVarsFromScript } from "./K6TestWizard";

const apiMock = vi.hoisted(() => ({
  getClusters: vi.fn(),
  getTemplates: vi.fn(),
  getRunDefaults: vi.fn(),
  getNamespaces: vi.fn(),
  getServiceAccounts: vi.fn(),
  listPods: vi.fn(),
  resolveClusterImage: vi.fn(),
  createCRD: vi.fn(),
  listFiles: vi.fn(),
  getTestPayloadCapabilities: vi.fn(),
  checkS3TestPayloads: vi.fn(),
}));

vi.mock("@/services/api", () => ({ api: apiMock }));
vi.mock("@/components/PreferencesContext", () => ({
  usePreferences: () => ({ lang: "fr", t: (key: string) => key }),
}));
vi.mock("@/components/guardian/PreflightPanel", () => ({
  default: () => null,
}));
vi.mock("@/components/K6StagesVisualEditor", () => ({
  default: () => <div>visual-stage-editor</div>,
  LoadStageGraph: () => <div>load graph</div>,
}));

describe("K6TestWizard steps", () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    apiMock.getClusters.mockResolvedValue([
      {
        id: "cluster-a",
        name: "Cluster A",
        api_server_url: "",
        auth_type: "token",
        created_at: "",
        k6_operator_installed: true,
      },
    ]);
    apiMock.getTemplates.mockResolvedValue([
      {
        id: "template-a",
        name: "Smoke test",
        template_type: "testrun",
        parallelism: 2,
        script_name: "smoke-script",
        script_file: "script.js",
        cpu_limit: "500m",
        mem_limit: "512Mi",
        script_content:
          "export const options = { stages: [{ duration: '30s', target: 5 }] };",
        created_at: "",
      },
    ]);
    apiMock.getRunDefaults.mockResolvedValue({
      output_args: "",
      use_output: false,
      use_image: false,
      image_url: "",
      env_vars: [],
    });
    apiMock.getNamespaces.mockResolvedValue(["qa"]);
    apiMock.getServiceAccounts.mockResolvedValue([]);
    apiMock.listPods.mockResolvedValue([]);
    apiMock.resolveClusterImage.mockImplementation(
      async (_clusterId: string, image: string) => image,
    );
    apiMock.listFiles.mockResolvedValue([]);
    apiMock.getTestPayloadCapabilities.mockResolvedValue({});
  });

  it("shows configuration together and preserves JavaScript edits across review navigation", async () => {
    render(
      <K6TestWizard
        open
        advancedMode
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "quickOther" }));
    fireEvent.click(await screen.findByRole("button", { name: /Smoke test/ }));
    expect(await screen.findByLabelText("Cluster")).toBeTruthy();
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Namespace") as HTMLSelectElement).value,
      ).toBe("qa"),
    );
    expect(await screen.findByText("visual-stage-editor")).toBeTruthy();
    expect(await screen.findByLabelText("Limite CPU")).toBeTruthy();

    expect(
      await screen.findByRole("button", { name: /Lancer maintenant/ }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect((await screen.findAllByText("Vérification")).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByText("Cluster A / qa")).toBeTruthy();
    const edited = "export default function () { /* reviewed */ }";
    fireEvent.change(screen.getByLabelText("Script k6"), { target: { value: edited } });
    fireEvent.click(screen.getByRole("button", { name: "Retour" }));
    expect(screen.getByLabelText("Cluster")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect((screen.getByLabelText("Script k6") as HTMLTextAreaElement).value).toBe(edited);
  });

  it("does not fall back to default when no labeled namespace is returned", async () => {
    apiMock.getNamespaces.mockResolvedValue([]);
    render(
      <K6TestWizard
        open
        advancedMode={false}
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "quickOther" }));
    fireEvent.click(await screen.findByRole("button", { name: /Smoke test/ }));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Namespace") as HTMLSelectElement).value,
      ).toBe(""),
    );
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Complétez les champs obligatoires",
    );
  });

  it("closes the wizard with the Escape key", async () => {
    const onClose = vi.fn();
    render(
      <K6TestWizard
        open
        advancedMode={false}
        onClose={onClose}
        onCreated={() => undefined}
      />,
    );

    await screen.findByRole("dialog", { name: "Nouveau test" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("adds selected action variables to the new test", async () => {
    render(
      <K6TestWizard
        open
        advancedMode={false}
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "quickOther" }));
    fireEvent.click(await screen.findByRole("button", { name: /Smoke test/ }));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Namespace") as HTMLSelectElement).value,
      ).toBe("qa"),
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: /Amazon S3/ }));
    expect(screen.getByDisplayValue("S3_PRESIGNED_URL")).toBeTruthy();
    const s3Url = screen.getByLabelText("S3_PRESIGNED_URL") as HTMLInputElement;
    fireEvent.change(s3Url, { target: { value: "https://bucket.s3.amazonaws.com/object" } });
    expect(s3Url.value).toBe("https://bucket.s3.amazonaws.com/object");
  });

  it("allows clicking stepper buttons to navigate steps", async () => {
    render(
      <K6TestWizard
        open
        advancedMode
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "quickOther" }));
    fireEvent.click(await screen.findByRole("button", { name: /Smoke test/ }));
    await waitFor(() => expect((screen.getByLabelText("Namespace") as HTMLSelectElement).value).toBe("qa"));
    fireEvent.click(screen.getByRole("button", { name: "Vérification" }));
    expect(screen.queryByLabelText("Cluster")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "quickPrepare" }));
    expect(screen.getByLabelText("Cluster")).toBeTruthy();
  });

  it("reviews inline and S3 payloads and verifies access with the selected ServiceAccount", async () => {
    apiMock.getTestPayloadCapabilities.mockResolvedValue({ local: true, enabled: true });
    apiMock.getServiceAccounts.mockResolvedValue(["workload-reader"]);
    apiMock.checkS3TestPayloads.mockRejectedValueOnce(new Error("Object not found", { cause: "s3_missing" }))
      .mockResolvedValue([{alias: "orders.json", mountPath: "/payloads/orders.json", size: 42, versionId: "v2", versionPolicy: "pinned"}]);
    render(<K6TestWizard open advancedMode onClose={() => undefined} onCreated={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "quickOther" }));
    fireEvent.click(await screen.findByRole("button", { name: /Smoke test/ }));
    await waitFor(() => expect((screen.getByLabelText("Namespace") as HTMLSelectElement).value).toBe("qa"));
    await screen.findByRole("option", { name: "workload-reader" });
    fireEvent.change(screen.getByLabelText("Compte de service"), { target: { value: "workload-reader" } });
    fireEvent.click(await screen.findByRole("button", { name: "wizardInlineAdd" }));
    fireEvent.change(screen.getByLabelText("wizardS3Alias"), { target: { value: "inline.json" } });
    const inlineFixture = '{"fixture":"<img src=x>"}';
    fireEvent.change(screen.getByLabelText("wizardInlineContent"), { target: { value: inlineFixture } });
    fireEvent.click(screen.getByLabelText("wizardPayloadPreview"));
    fireEvent.click(screen.getByRole("button", { name: "wizardS3Add" }));
    fireEvent.change(screen.getAllByLabelText("wizardS3Alias")[1], { target: { value: "inline.json" } });
    fireEvent.change(screen.getByLabelText("wizardS3Bucket"), { target: { value: "test-data" } });
    fireEvent.change(screen.getByLabelText("wizardS3Key"), { target: { value: "fixtures/orders.json" } });
    fireEvent.change(screen.getByLabelText("wizardS3Region"), { target: { value: "eu-west-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect(await screen.findByText("wizardLocalPayloadInvalid")).toBeTruthy();
    fireEvent.change(screen.getAllByLabelText("wizardS3Alias")[1], { target: { value: "orders.json" } });
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect(screen.getByText(/\/payloads\/inline.json/)).toBeTruthy();
    const preview = screen.getByText(inlineFixture);
    expect(preview.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "wizardS3Check" }));
    expect((await screen.findByRole("alert")).textContent).toContain("wizardS3Missing");
    fireEvent.click(screen.getByRole("button", { name: "wizardS3Check" }));
    expect(await screen.findByText(/v2/)).toBeTruthy();
    expect(apiMock.checkS3TestPayloads).toHaveBeenCalledWith("cluster-a", "qa", expect.objectContaining({ serviceAccount: "workload-reader" }), expect.any(AbortSignal));
    fireEvent.click(screen.getByRole("button", { name: "Retour" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Amazon S3 1" })).getByRole("button", { name: "delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    expect(screen.queryByText(/\/payloads\/orders.json/)).toBeNull();
    expect(screen.getByText(/\/payloads\/inline.json/)).toBeTruthy();
  });

  it("dynamically sets testrun or job based on parallelism", async () => {
    render(
      <K6TestWizard
        open
        advancedMode
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "quickOther" }));
    fireEvent.click(await screen.findByRole("button", { name: /Smoke test/ }));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Namespace") as HTMLSelectElement).value,
      ).toBe("qa"),
    );
    
    const parallelismInput = await screen.findByLabelText("Parallélisme") as HTMLInputElement;
    expect(parallelismInput.value).toBe("2"); // default parallelism from template-a is 2
    
    // Change parallelism to 1
    fireEvent.change(parallelismInput, { target: { value: "1" } });
    expect(parallelismInput.value).toBe("1");
    
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    
    // Confirm it shows Job in review step
    expect((await screen.findAllByText("Job")).length).toBeGreaterThan(0);
    
    // Click stepper to go back and verify it switches to TestRun if parallelism is changed to > 1
    fireEvent.click(screen.getByRole("button", { name: "quickPrepare" }));
    const pInput = await screen.findByLabelText("Parallélisme") as HTMLInputElement;
    fireEvent.change(pInput, { target: { value: "3" } });
    
    fireEvent.click(screen.getByRole("button", { name: "Vérification" }));
    expect((await screen.findAllByText("TestRun")).length).toBeGreaterThan(0);
  });
});

describe("extractEnvVarsFromScript helper", () => {
  it("extracts env variables with dot and bracket notations", () => {
    const script = `
      export default function() {
        http.get("https://" + __ENV.TARGET_HOST + "/api");
        const tok = __ENV["API_TOKEN"];
        const another = __ENV['OTHER_VAR'];
        console.log(__ENV.USER_ID);
      }
    `;
    const vars = extractEnvVarsFromScript(script);
    expect(vars).toContain("TARGET_HOST");
    expect(vars).toContain("API_TOKEN");
    expect(vars).toContain("OTHER_VAR");
    expect(vars).toContain("USER_ID");
    expect(vars.length).toBe(4);
  });
});
