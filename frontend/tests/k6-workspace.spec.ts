import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("role", "editor");
    localStorage.setItem("username", "qa-user");
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/k8s/active-tests") return route.fulfill({ json: { active_count: 1, first_active: "checkout-load" } });
    if (url.pathname === "/api/k8s/operator-status") return route.fulfill({ json: { status: "ready", accessible_count: 1, deployed_count: 1, total_count: 1 } });
    if (url.pathname === "/api/v1/fleet/summary") return route.fulfill({ json: { total_accounts: 1, total_clusters: 1, online_clusters: 1, active_schedules: 1, active_test_runs: 1, open_guardian_blocks: 0, clusters: [] } });
    if (url.pathname === "/api/auth/me")
      return route.fulfill({ json: { username: "qa-user", role: "editor" } });
    if (url.pathname === "/api/k8s/clusters")
      return route.fulfill({
        json: [
          {
            id: "cluster-a",
            name: "Cluster A",
            api_server_url: "",
            auth_type: "token",
            created_at: "",
            k6_operator_installed: true,
          },
        ],
      });
    if (url.pathname.endsWith("/namespaces"))
      return route.fulfill({ json: ["qa"] });
    if (url.pathname.endsWith("/crds"))
      return route.fulfill({
        json: [
          {
            apiVersion: "k6.io/v1alpha1",
            kind: "TestRun",
            metadata: {
              name: "checkout-load",
              namespace: "qa",
              creationTimestamp: "2026-07-17T08:00:00Z",
            },
            spec: {
              parallelism: 2,
              script: {
                configMap: { name: "checkout-script", file: "script.js" },
              },
            },
            status: { stage: "running" },
          },
        ],
      });
    if (url.pathname.endsWith("/batch-workloads"))
      return route.fulfill({
        json: [
          {
            apiVersion: "batch/v1",
            kind: "Job",
            metadata: {
              name: "catalog-job",
              namespace: "qa",
              creationTimestamp: "2026-07-17T07:00:00Z",
            },
            spec: { script: { configMap: { name: "catalog-script" } } },
            status: { stage: "complete" },
          },
          {
            apiVersion: "batch/v1",
            kind: "CronJob",
            metadata: {
              name: "nightly-checkout",
              namespace: "qa",
              creationTimestamp: "2026-07-16T07:00:00Z",
            },
            spec: {
              schedule: "0 9 * * *",
              script: { configMap: { name: "checkout-script" } },
            },
            status: { stage: "", active: true },
          },
        ],
      });
    if (url.pathname === "/api/settings/templates")
      return route.fulfill({
        json: [
          {
            id: "template-a",
            name: "Checkout template",
            template_type: "testrun",
            parallelism: 2,
            script_name: "checkout-script",
            script_file: "script.js",
            cpu_limit: "500m",
            mem_limit: "512Mi",
            script_content: "export default function () {}",
            created_at: "",
          },
        ],
      });
    if (url.pathname === "/api/settings/defaults")
      return route.fulfill({
        json: {
          output_args: "",
          use_output: "false",
          use_image: "false",
          image_url: "",
          env_vars: [],
        },
      });
    if (url.pathname.endsWith("/configmaps"))
      return route.fulfill({
        json: [
          {
            name: "checkout-script",
            namespace: "qa",
            data: { "script.js": "export default function () {}" },
          },
        ],
      });
    return route.fulfill({ json: [] });
  });
});

test("shows TestRun and Job together, then the CronJob schedule", async ({
  page,
}) => {
  await page.goto("/tests");
  await expect(page.getByRole("heading", { name: "K6 Tests" })).toBeVisible();
  await expect(page.getByText("checkout-load")).toBeVisible();
  await expect(page.getByText("catalog-job")).toBeVisible();

  await page.getByRole("button", { name: "Schedules" }).click();
  await expect(page.getByText("nightly-checkout")).toBeVisible();
  await expect(page.getByText("Every day at 09:00")).toBeVisible();
});

test("keeps legacy schedules links compatible", async ({ page }) => {
  await page.goto("/schedules");
  await expect(page).toHaveURL(/\/tests\?tab=schedules/);
  await expect(page.getByText("nightly-checkout")).toBeVisible();
});

test("keeps Continue visible and closes the wizard with Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto("/tests");
  await page.getByRole("button", { name: "New test" }).click();
  await page.getByRole("button", { name: "Other types of tests" }).click();

  const dialog = page.getByRole("dialog", { name: "New test" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /Checkout template/ }).click();
  await expect(dialog.getByRole("combobox", { name: /^Namespace/ })).toHaveValue("qa");

  await expect(
    dialog.getByRole("button", { name: "Continue" }),
  ).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("shows schedule actions above the table and uses the portal confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto("/tests?tab=schedules");
  await expect(page.getByText("nightly-checkout")).toBeVisible();

  await page.getByRole("button", { name: "More actions" }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("button", { name: "Modifier" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Delete" })).toBeVisible();
  await expect(menu).toBeInViewport();

  await menu.getByRole("button", { name: "Delete" }).click();
  await expect(
    page.getByRole("dialog", { name: "Delete this resource?" }),
  ).toBeVisible();
});

test("configures a guided HTTP test, previews its script and restores a safe draft", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 850 });
  await page.goto("/tests");
  await page.getByRole("button", { name: "New test" }).click();
  await page.getByRole("button", { name: "Other types of tests" }).click();
  const dialog = page.getByRole("dialog", { name: "New test" });
  await dialog.getByRole("button", { name: /Start an HTTP test/ }).click();
  await expect(dialog.getByRole("combobox", { name: /^Namespace/ })).toHaveValue("qa");
  await dialog.getByLabel("Target URL").fill("https://example.test/api?token=not-persisted");
  await dialog.getByLabel("Virtual users", { exact: true }).fill("25");
  await dialog.getByLabel("HTTP method").selectOption("POST");
  await dialog.getByLabel("Request body").fill('{"message":"not-persisted"}');
  await expect(dialog.locator("pre")).toContainText('"vus": 25');
  await expect(dialog.locator("pre")).toContainText("p(95)<500");
  await dialog.getByRole("button", { name: "Save draft" }).click();
  await page.screenshot({ path: "/tmp/k6-guided-wizard.png", fullPage: true });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New test" }).click();
  await page.getByRole("button", { name: "Other types of tests" }).click();
  await dialog.getByRole("button", { name: "Restore draft" }).click();
  await expect(dialog.getByLabel("Target URL")).toHaveValue("https://example.test/api");
  await expect(dialog.getByLabel("Request body")).toHaveValue("");
  await expect(dialog.getByLabel("Virtual users", { exact: true })).toHaveValue("25");
});

for (const theme of ["light", "dark"]) {
  test(`combines chaos with HTTP and keeps controls readable in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 900 });
    await page.goto("/tests");
    await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
    await page.getByRole("button", { name: "New test" }).click();
    const dialog = page.getByRole("dialog", { name: "New test" });
    await page.route("**/pods?namespace=qa", route => route.fulfill({json:[
      {namespace:"qa", status:"Running", labels:{app:"checkout"}},
      {namespace:"qa", status:"Running", labels:{app:"catalog"}},
    ]}));
    await expect(dialog.locator("pre")).toHaveCount(0);
    await dialog.getByLabel("Target URL").fill("https://example.test/health");
    await dialog.getByLabel("Target VUs").first().fill("3");
    for (const [name, target] of [["Pod kill","checkout"],["Network latency","catalog"]]) {
      await dialog.getByRole("checkbox",{name,exact:true}).check();
      const panel = dialog.getByRole("group",{name,exact:true});
      await panel.getByLabel("Pod label key").selectOption("app");
      await panel.getByLabel("Pod label value").selectOption(target);
    }
    const contrast = await dialog.getByLabel("Target URL").evaluate(el => {
      const style = getComputedStyle(el);
      const luminance = (color: string) => {
        const [r,g,b] = color.match(/[\d.]+/g)!.slice(0,3).map(v => Number(v)/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
        return r*.2126+g*.7152+b*.0722;
      };
      const a=luminance(style.color), b=luminance(style.backgroundColor);
      return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: `/tmp/k6-combined-${theme}.png`, fullPage: true });
    await dialog.getByRole("checkbox", {name:"Network latency"}).uncheck();
    await expect(dialog.getByRole("group",{name:"Network latency"})).toHaveCount(0);
    await dialog.getByRole("checkbox", {name:"Network latency"}).check();
    await page.setViewportSize({width:900,height:600});
    await dialog.getByRole("button",{name:"Review and launch"}).last().click();
    await expect(dialog.getByText("app=checkout")).toBeVisible();
    await expect(dialog.getByText("app=catalog")).toBeVisible();

  });
}


for (const palette of ["royal-vibrant", "golden-harvest", "cyber-neon", "gradient-blues"]) {
  for (const theme of ["light", "dark"]) {
    test(`contrast audit ${palette} ${theme}`, async ({page}) => {
      const { textContrastFailures, controlContrast } = await import("./helpers/contrast");
      const { writeFileSync } = await import("node:fs");
      const results: Record<string, unknown> = {};
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.route("**/api/influx/runs", route => route.fulfill({ json: [{ test_run_id: "contrast-run", cluster: "cluster-a", namespace: "qa", start_time: "2026-10-12T10:00:00Z", duration_seconds: 60, max_vus: 10, avg_req_duration_ms: 120 }] }));
      await page.route("**/api/influx/runs/*/metrics?*", route => route.fulfill({ json: [{ timestamp: "2026-10-12T10:00:00Z", metric: "http_req_duration", value: 100 }, { timestamp: "2026-10-12T10:00:05Z", metric: "http_req_duration", value: 140 }] }));
      await page.addInitScript(({theme,palette}) => { localStorage.setItem("pref-theme", theme); localStorage.setItem("pref-palette", palette); localStorage.setItem("k6-advanced-mode", "true"); }, {theme,palette});
      for (const path of ["/tests","/tests?tab=schedules","/tests?tab=scripts","/clusters","/metrics","/settings","/","/login"]) {
        await page.goto(path);
        await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
        await expect(page.locator("html")).toHaveAttribute("data-palette", palette);
        await expect(page.locator("html")).toHaveAttribute("data-color-scheme", theme);
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        if (path === "/metrics") await expect(page.locator(".recharts-line-curve")).toBeVisible();
        if (path === "/tests") {
          const advanced = page.getByRole("button", { name: "Advanced Kubernetes" });
          await expect(advanced).toHaveAttribute("aria-pressed", "true");
          expect(await controlContrast(advanced)).toBeGreaterThanOrEqual(4.5);
          await advanced.hover();
          expect(await controlContrast(advanced)).toBeGreaterThanOrEqual(4.5);
          await advanced.focus();
          await expect(advanced).toHaveCSS("outline-style", "solid");
          await advanced.click();
          const simple = page.getByRole("button", { name: "Simple mode" });
          await expect(simple).toHaveAttribute("aria-pressed", "false");
          expect(await controlContrast(simple)).toBeGreaterThanOrEqual(4.5);
          await simple.click();
          const create = page.getByRole("button", { name: "New test" });
          expect(await controlContrast(create)).toBeGreaterThanOrEqual(4.5);
          await create.hover();
          expect(await controlContrast(create)).toBeGreaterThanOrEqual(4.5);
        }
        for (const control of await page.locator('button[class*="from-"], input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="color"]), select, textarea').all()) {
          if (await control.isVisible() && await control.isEnabled()) expect.soft(await controlContrast(control), `${path} / ${palette} / ${theme} / ${await control.getAttribute("class")}`).toBeGreaterThanOrEqual(4.5);
        }
        const failures = await textContrastFailures(page);
        results[path] = failures;
        expect.soft(failures, `${path} / ${palette} / ${theme}`).toEqual([]);
        if (path === "/tests" && palette === "royal-vibrant") await page.screenshot({ path: `/tmp/k6-contrast-fixed-${theme}.png`, fullPage: true });
      }
      expect(pageErrors).toEqual([]);
      writeFileSync(`/tmp/k6-contrast-${palette}-${theme}.json`, JSON.stringify(results,null,2));
    });
  }
}


test("preserves contrast when the system color scheme changes", async ({page}) => {
  const { controlContrast, textContrastFailures } = await import("./helpers/contrast");
  await page.addInitScript(() => { localStorage.setItem("pref-theme", "system"); localStorage.setItem("pref-palette", "golden-harvest"); localStorage.setItem("k6-advanced-mode", "true"); });
  await page.emulateMedia({colorScheme:"dark"});
  await page.goto("/tests");
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark");
  const advanced = page.getByRole("button", {name:"Advanced Kubernetes"});
  expect(await controlContrast(advanced)).toBeGreaterThanOrEqual(4.5);
  await page.emulateMedia({colorScheme:"light"});
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "light");
  expect(await controlContrast(advanced)).toBeGreaterThanOrEqual(4.5);
  await page.getByRole("button", {name:"New test"}).click();
  expect(await textContrastFailures(page)).toEqual([]);
});

test("configures a dataset and threshold with the keyboard", async ({ page }) => {
  await page.route("**/files/upload", route => route.fulfill({ json: { filename: "users.csv" } }));
  await page.goto("/tests");
  const tabTo = async (target: import("@playwright/test").Locator) => {
    await expect(target).toBeVisible();
    for (let count = 0; count < 100; count++) {
      if (await target.evaluate(el => el === document.activeElement)) return;
      await page.keyboard.press("Tab");
    }
    await expect(target).toBeFocused();
  };
  await tabTo(page.getByRole("button", { name: "New test" }));
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New test" });
  await tabTo(dialog.getByRole("button", { name: "Other types of tests" }));
  await page.keyboard.press("Enter");
  for (const name of ["Load test", "Chaos test", "AWS resources"]) {
    await expect(dialog.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await expect(dialog.getByRole("button", { name: /Checkout template/ })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("combobox", { name: /^Namespace/ })).toHaveValue("qa");
  await tabTo(dialog.getByRole("navigation", { name: "Prepare the test" }).getByRole("button", { name: "Resources" }));
  await page.keyboard.press("Enter");

  const upload = dialog.getByLabel("Upload a file");
  await expect(upload).toBeAttached();
  await tabTo(upload);
  await expect(upload.locator("..")).toHaveCSS("outline-style", "solid");
  const chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (await chooser).setFiles({ name: "users.csv", mimeType: "text/csv", buffer: Buffer.from("id\n1\n") });
  await expect(dialog.getByRole("button", { name: "users.csv" })).toBeVisible();

  const metric = dialog.getByRole("combobox", { name: "Metric", exact: true });
  await tabTo(metric);
  await expect(dialog.getByRole("spinbutton", { name: "Target duration (ms)" })).toBeVisible();
  await page.keyboard.type("http_req_failed");
  await expect(metric).toHaveValue("http_req_failed");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("combobox", { name: "Comparator" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("spinbutton", { name: "Target error rate (0–1)" })).toBeFocused();
  await page.keyboard.type("0.01");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Add Rule" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("< 0.01", { exact: true })).toBeVisible();
  await tabTo(dialog.getByRole("button", { name: "Continue" }));
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("textbox", { name: "k6 script" })).toHaveValue(/rate<0.01/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

for (const [language, newTest, load, chaos, aws] of [
  ["fr", "Nouveau test", "Test de charge", "Test de chaos", "Ressources AWS"],
  ["de", "Neuer Test", "Lasttest", "Chaostest", "AWS-Ressourcen"],
  ["es", "Nueva prueba", "Prueba de carga", "Prueba de caos", "Recursos de AWS"],
  ["he", "בדיקה חדשה", "בדיקת עומס", "בדיקת כאוס", "משאבי AWS"],
  ["zh", "新建测试", "负载测试", "混沌测试", "AWS 资源"],
]) {
  test(`shows template categories in ${language}`, async ({ page }) => {
    await page.addInitScript(lang => localStorage.setItem("pref-lang", lang), language);
    await page.goto("/tests");
    await page.getByRole("button", { name: newTest }).click();
    const dialog = page.getByRole("dialog", { name: newTest });
    const other = { fr: "Autres types de tests", de: "Andere Testarten", es: "Otros tipos de pruebas", he: "סוגי בדיקות נוספים", zh: "其他测试类型" };
    await dialog.getByRole("button", { name: other[language as keyof typeof other] }).click();
    for (const name of [load, chaos, aws]) {
      await expect(dialog.getByRole("region", { name, exact: true })).toBeVisible();
    }
  });
}

test("renders the Hebrew wizard in RTL and localizes S3 errors", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("pref-lang", "he"));
  await page.route("**/s3-payload-capability?*", route => route.fulfill({ json: { enabled: true, local: true } }));
  await page.route("**/service-accounts?*", route => route.fulfill({ json: ["reader"] }));
  await page.route("**/s3-payload-preflight?*", route => route.fulfill({ status: 502, json: { code: "s3_runner", error: "Internal diagnostic" } }));
  await page.goto("/tests");
  await page.getByRole("button", { name: "בדיקה חדשה" }).click();
  const dialog = page.getByRole("dialog", { name: "בדיקה חדשה" });
  await dialog.getByRole("button", { name: "סוגי בדיקות נוספים" }).click();
  await expect(dialog.getByRole("navigation", { name: "הכנת הבדיקה" }).locator("..")).toHaveCSS("direction", "rtl");
  await dialog.getByRole("combobox", { name: "חשבון שירות" }).selectOption("reader");
  await dialog.getByRole("button", { name: "הוספת קובץ S3" }).click();
  await dialog.getByLabel("כינוי קובץ").fill("orders.json");
  await dialog.getByLabel("דלי", { exact: true }).fill("fixtures");
  await dialog.getByLabel("מפתח אובייקט").fill("orders.json");
  await dialog.getByLabel("אזור", { exact: true }).fill("eu-west-1");
  await dialog.getByRole("button", { name: "המשך", exact: true }).click();
  const editor = dialog.getByRole("textbox", { name: "סקריפט k6", exact: true });
  await expect(editor).toHaveCSS("direction", "ltr");
  await expect(editor.locator("..").locator("..")).toHaveCSS("direction", "rtl");
  await dialog.getByRole("button", { name: "בדיקת גישה ל-S3" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("ה-ServiceAccount שנבחר אינו יכול לקרוא את האובייקט ב-S3.");
});

test("prepares a first HTTP test and opens its measured result", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let runName = "";
  let reviewedScript = "";
  await page.route("**/api/v1/guardian/validate", route => {
    const spec = route.request().postDataJSON().payload;
    expect(spec.resource_kind).toBe("job");
    expect(spec.scriptContent).toContain('"vus": 1');
    expect(spec.scriptContent).toContain('"duration": "30s"');
    expect(spec.scriptContent).not.toContain('"thresholds":');
    expect(spec.scriptContent).toBe(reviewedScript);
    return route.fulfill({ json: { id: "check", stream_url: "/api/qa-stream" } });
  });
  await page.route("**/api/qa-stream", route => route.fulfill({
    contentType: "text/event-stream", body: 'data: {"done":true,"report":{"verdict":"pass"}}\n\n',
  }));
  await page.route("**/crds?namespace=qa", route => {
    const spec = route.request().postDataJSON();
    expect(spec.scriptContent).toBe(reviewedScript);
    runName = spec.name;
    return route.fulfill({ json: { metadata: { name: runName } } });
  });
  await page.route("**/batch-workloads?namespace=qa", route => route.fulfill({
    json: [{kind:"Job",metadata:{name:runName,namespace:"qa"},spec:{},status:{stage:"finished"}}]
  }));
  await page.route("**/pods?namespace=qa", route => route.fulfill({json:[{name:"qa-pod",labels:{"job-name":runName}}]}));
  await page.route("**/qa-pod/logs?*", route => route.fulfill({
    body:'STRATOS_HTTP_RESULT {"p95":42,"errors":2,"passed":null}'
  }));
  await page.goto("/tests");
  await page.getByRole("button", { name: "New test" }).click();
  const dialog = page.getByRole("dialog", { name: "New test" });
  await dialog.getByRole("button", {name:"Guided HTTP test"}).click();
  await dialog.getByLabel("Target URL").fill("https://example.test/health");
  await expect(dialog.getByLabel("Target", { exact: true })).toHaveValue("0");
  await dialog.getByRole("button", { name: "Review and launch" }).click();
  const editor = dialog.getByRole("textbox", { name: "k6 script" });
  await expect(editor).toBeVisible();
  reviewedScript = await editor.inputValue() + "\n// Reviewed in the wizard\n";
  await editor.fill(reviewedScript);
  await dialog.getByRole("button", { name: "Back" }).click();
  await dialog.getByRole("button", { name: "Review and launch" }).click();
  await expect(editor).toHaveValue(reviewedScript);
  await dialog.getByRole("button", { name: "Launch now" }).click();
  await page.getByRole("button", { name: "Proceed", exact: true }).click();
  const follow = page.getByRole("dialog", { name: "Test progress" });
  await expect(follow).toContainText("42 ms");
  await expect(follow.locator("dd").last()).toHaveText("2");
});

test("requires a destination choice and keeps optional settings when going back", async ({ page }) => {
  await page.route("**/namespaces", route => route.fulfill({json:["dev","qa"]}));
  await page.goto("/tests");
  await page.getByRole("button", { name: "New test" }).click();
  const dialog = page.getByRole("dialog", { name: "New test" });
  await dialog.getByRole("button", {name:"Guided HTTP test"}).click();
  await dialog.getByLabel("Target URL").fill("https://example.test/health");
  await dialog.getByLabel("This API requires a token").check();
  await dialog.getByLabel(/Secret name/i).fill("api-auth");
  await dialog.getByLabel("Add a response time goal").check();
  await expect(dialog.getByRole("button", {name:"Review and launch"})).toBeDisabled();
  await dialog.getByRole("combobox").selectOption({label:"Cluster A / qa"});
  await dialog.getByRole("button", { name: "Review and launch" }).click();
  await expect(dialog.getByRole("button", {name:"Launch now"})).toBeEnabled();
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByLabel(/Secret name/i)).toHaveValue("api-auth");
  await expect(dialog.getByLabel("Add a response time goal")).toBeChecked();
});

test("scopes discovered pod labels to the current destination", async ({page}) => {
  await page.route("**/namespaces", route => route.fulfill({json:["qa","dev"]}));
  await page.route("**/pods?namespace=qa", route => route.fulfill({json:[{namespace:"qa",name:"cart-1",status:"Running",labels:{app:"cart"},ports:[8080]}]}));
  await page.route("**/pods?namespace=dev", route => route.fulfill({json:[]}));
  await page.goto("/tests");
  await page.getByRole("button",{name:"New test"}).click();
  const dialog = page.getByRole("dialog",{name:"New test"});
  await dialog.getByRole("checkbox",{name:"Load test"}).uncheck();
  await dialog.getByRole("checkbox",{name:"Pod kill"}).check();
  await dialog.getByRole("combobox",{name:"Namespace"}).selectOption("qa");
  await dialog.getByLabel("Pod label key").selectOption("app");
  await dialog.getByLabel("Pod label value").selectOption("cart");
  await expect(dialog.getByRole("button",{name:"Review and launch"}).last()).toBeEnabled();
  await dialog.getByRole("combobox",{name:"Namespace"}).selectOption("dev");
  await expect(dialog.getByText("No labels found on active pods in this namespace.").first()).toBeVisible();
  await expect(dialog.getByLabel("Pod label value")).toBeDisabled();
  await expect(dialog.getByRole("button",{name:"Review and launch"}).last()).toBeDisabled();
});

test("modifies load stages and chaos action timings directly on the graph", async ({ page }) => {
  await page.route("**/pods?namespace=qa", route => route.fulfill({
    json: [{ namespace: "qa", name: "checkout-1", status: "Running", labels: { app: "checkout" }, ports: [8080] }],
  }));
  await page.goto("/tests");
  await page.getByRole("button", { name: "New test" }).click();
  const dialog = page.getByRole("dialog", { name: "New test" });

  await dialog.getByRole("button", { name: "Ramp (1m)" }).click();
  await dialog.getByRole("checkbox", { name: "Pod kill", exact: true }).check();
  await dialog.getByRole("checkbox", { name: "Network latency", exact: true }).check();

  // Drag stage 1 point vertically + horizontally on the SVG graph
  const stageHandle = dialog.locator('[data-stage-handle="0"]');
  await stageHandle.scrollIntoViewIfNeeded();
  const stageBox = await stageHandle.boundingBox();
  expect(stageBox).toBeTruthy();
  await page.mouse.move(stageBox!.x + stageBox!.width / 2, stageBox!.y + stageBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(stageBox!.x + stageBox!.width / 2 + 40, stageBox!.y + stageBox!.height / 2 - 45, { steps: 6 });
  await page.mouse.up();

  const firstVuInput = dialog.getByLabel("Target VUs").first();
  const firstDurInput = dialog.getByLabel("Duration").first();
  expect(Number(await firstVuInput.inputValue())).toBeGreaterThan(10);
  expect(await firstDurInput.inputValue()).not.toBe("15s");

  // Drag Pod kill marker directly on the graph -> updates Start after (seconds)
  const podKillHandle = dialog.locator('[data-marker-handle="pod_kill-point"]');
  await podKillHandle.scrollIntoViewIfNeeded();
  const killBox = await podKillHandle.boundingBox();
  expect(killBox).toBeTruthy();
  await page.mouse.move(killBox!.x + killBox!.width / 2, killBox!.y + killBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(killBox!.x + killBox!.width / 2 + 80, killBox!.y + killBox!.height / 2, { steps: 6 });
  await page.mouse.up();

  const podKillGroup = dialog.getByRole("group", { name: "Pod kill", exact: true });
  const killStartVal = Number(await podKillGroup.getByLabel("Start after (seconds)").inputValue());
  expect(killStartVal).toBeGreaterThan(20);

  // Drag Network latency right resize handle directly on the graph -> updates Duration (seconds)
  const latEndHandle = dialog.locator('[data-marker-handle="network_latency-end"]');
  await latEndHandle.scrollIntoViewIfNeeded();
  const latBox = await latEndHandle.boundingBox();
  expect(latBox).toBeTruthy();
  await page.mouse.move(latBox!.x + latBox!.width / 2, latBox!.y + latBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(latBox!.x + latBox!.width / 2 + 70, latBox!.y + latBox!.height / 2, { steps: 6 });
  await page.mouse.up();

  const latGroup = dialog.getByRole("group", { name: "Network latency", exact: true });
  const latDurVal = Number(await latGroup.getByLabel("Duration (seconds)").inputValue());
  expect(latDurVal).toBeGreaterThan(10);
});

test("reads runner logs and stops the selected execution", async ({ page }) => {
  await page.route("**/clusters/cluster-a/pods?namespace=qa", route => route.fulfill({
    json: [{ name: "checkout-load-runner", status: "Running", labels: {} }],
  }));
  await page.route("**/pods/checkout-load-runner/logs?*", route => route.fulfill({
    contentType: "text/plain", body: "k6 runner log",
  }));
  await page.route("**/crds/checkout-load?*", route => route.fulfill({ json: { success: true } }));

  await page.goto("/tests");
  const execution = page.getByRole("row", { name: /checkout-load/ });
  await execution.getByRole("button", { name: "checkout-load" }).click();
  await page.getByRole("button", { name: "Logs", exact: true }).click();
  await expect(page.getByText("k6 runner log")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await execution.getByRole("button", { name: "Stop test" }).click();
  const confirmation = page.getByRole("dialog", { name: "Stop this test run?" });
  const deletion = page.waitForRequest(request => request.method() === "DELETE" &&
    request.url().includes("/crds/checkout-load") &&
    new URL(request.url()).searchParams.get("kind") === "TestRun");
  await confirmation.getByRole("button", { name: "Stop test" }).click();
  await deletion;
  await expect(page.getByText("The test run was stopped.")).toBeVisible();
});

test("compares archived runs and displays each verdict in French", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("pref-lang", "fr"));
  const shared = {
    cluster_id: "cluster-a",
    namespace: "qa",
    kind: "TestRun",
    status: "succeeded",
    trigger: "manual",
    parallelism: 2,
    runner_image: "grafana/k6:stable",
    created_ms: Date.UTC(2026, 10, 30, 8),
    finished_ms: Date.UTC(2026, 10, 30, 8, 1),
  };
  const candidate = { ...shared, id: "current", name: "checkout-current" };
  const baseline = { ...shared, id: "baseline", name: "checkout-baseline" };
  await page.route("**/api/v1/executions?**", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has("cluster_id")) {
      expect(query.get("namespace")).toBe("qa");
      expect(query.get("cluster_id")).toBe("cluster-a");
      if (query.get("before") === "next-page") {
        return route.fulfill({ json: { runs: [baseline], next: "" } });
      }
      return route.fulfill({ json: { runs: [candidate], next: "next-page" } });
    }
    return route.fulfill({ json: { runs: [candidate, baseline], next: "" } });
  });
  await page.route("**/api/v1/executions/current/compare?baseline=baseline", (route) =>
    route.fulfill({
      json: {
        verdict: "regression",
        signals: [
          { metric: "p95", unit: "percent", baseline: 200, candidate: 250, delta: 25, tolerance: 15, verdict: "regression" },
          { metric: "error_rate", unit: "percentage_points", baseline: 0.01, candidate: 0.015, delta: 0.5, tolerance: 1, verdict: "pass" },
          { metric: "throughput", unit: "percent", baseline: 50, candidate: null, delta: null, tolerance: 10, verdict: "missing" },
        ],
      },
    }),
  );

  await page.goto("/tests");
  await page.getByRole("button", { name: "Historique" }).click();
  await expect(page).toHaveURL(/tab=history/);
  const action = page.getByRole("row", { name: /checkout-current/ }).getByRole("button", { name: "Comparer à une référence" });
  await action.click();
  const dialog = page.getByRole("dialog", { name: "Comparer à une référence" });
  await expect(dialog.getByText(/Aucune référence compatible/)).toBeVisible();
  await dialog.getByRole("button", { name: "Charger les exécutions précédentes" }).click();
  await dialog.getByLabel("Exécution de référence").selectOption("baseline");
  await dialog.getByRole("button", { name: "Comparer", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Régression");
  await expect(dialog.getByRole("row", { name: /Latence HTTP p95/ })).toContainText("250 ms");
  await expect(dialog.getByRole("row", { name: /Taux d’erreur HTTP/ })).toContainText("+0,5 pt");
  await expect(dialog.getByRole("row", { name: /Débit HTTP/ })).toContainText("Indisponible");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(action).toBeFocused();
});
