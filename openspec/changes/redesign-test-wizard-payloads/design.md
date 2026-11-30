## Context

`K6TestWizard` currently owns a six-step flow, several authoring modes, environment-variable extraction, script generation, dataset uploads, and submission payload construction. The backend already accepts `datasetFiles`, reads workspace-scoped uploads, creates ConfigMaps, and mounts them under `/datasets`; this works for small local files but does not model payload sources or scale to S3 objects. The redesign crosses frontend state, API contracts, AWS authorization, and Kubernetes Job/TestRun generation, while preserving existing templates and run types.

## Goals / Non-Goals

**Goals:**

- Present all authoring controls on one configuration page and a complete, editable review on a second page.
- Keep one canonical draft across both pages, including target, load/chaos/AWS actions, resources, schedule, environment variables, payloads, and script state.
- Support inline, uploaded, and S3-backed payloads with deterministic aliases and mount paths that k6 scripts can consume.
- Use workload identity and short-lived AWS authorization only; do not send AWS credentials or sensitive retrieval tokens to the browser.
- Preserve compatibility for existing templates and `datasetFiles` submissions while introducing a typed payload contract.
- Keep Job, CronJob, and TestRun behavior aligned and testable.

**Non-Goals:**

- Building a general-purpose S3 browser across every account and bucket.
- Editing remote S3 object contents from the wizard.
- Storing long-lived AWS access keys, embedding credentials in generated JavaScript, or exposing secret environment-variable values in summaries.
- Replacing the existing template, Guardian/preflight, scheduling, or metrics systems.
- Providing arbitrary payload transformation pipelines; the first version mounts source bytes unchanged.

## Decisions

### 1. Use a two-page draft state machine

The wizard will use `configure` and `review` as its only top-level pages. A typed `TestWizardDraft` will own every option now spread across step-local state. Validation will be section-based so the configuration page can focus and scroll to the first invalid field, while the review page can link each summary card back to its source section.

The existing specialized editors remain reusable sections inside the configuration page rather than becoming additional wizard steps. This limits regression risk and retains the current combined/guided/manual authoring modes.

**Alternative considered:** retain the six-step wizard and add a richer final screen. This would not meet the single-page configuration requirement and would continue to hide cross-field dependencies.

### 2. Separate generated script state from user overrides

The draft will keep `generatedScript`, `reviewScript`, and `scriptDirty`. Entering review generates a script only when no manual override exists. Editing the review editor sets `scriptDirty`; returning to configuration preserves the override. If configuration changes make the generated baseline stale, the review shows that status and offers an explicit regenerate action with confirmation before replacing edits. Submission always uses the visible `reviewScript`.

Environment variables referenced by the edited script will be re-extracted and reconciled with the environment-variable editor. Missing values are validation errors; secret-backed values are summarized by reference and never revealed.

**Alternative considered:** regenerate on every option change. This risks silently destroying user code and makes back-navigation unsafe.

### 3. Introduce typed payload descriptors

The API will add a versioned `payloads` array while continuing to accept legacy `datasetFiles`:

```json
{
  "id": "orders",
  "alias": "orders.json",
  "source": {
    "type": "upload",
    "fileId": "opaque-workspace-file-id"
  }
}
```

S3 sources use structured fields (`bucket`, `key`, optional `versionId`, `region`) rather than an arbitrary URL. Inline sources are size-limited and encoded as text or base64 according to media type. Aliases must be unique safe basenames, and mount paths are derived server-side under `/payloads`; the client cannot request arbitrary filesystem destinations.

The review displays source type, alias, size, media type, version/ETag metadata, and the script path. Content preview is limited, escaped, size-capped, and disabled for binary or sensitive payloads.

**Alternative considered:** extend `datasetFiles` with S3 URLs. Raw names and URLs are not a sufficient authorization boundary and make validation, metadata, and future source types ambiguous.

### 4. Resolve S3 through workload identity and an init container

The backend will validate the structured S3 reference, authorize it against the current workspace/cluster scope, and perform a metadata check using the platform's short-lived STS role path. At execution, an init container downloads each S3 object into an `emptyDir` payload volume using the selected Kubernetes ServiceAccount's EKS Pod Identity/IRSA permissions. The k6 container mounts the volume read-only.

The wizard must require a compatible ServiceAccount for S3 payloads and show a preflight failure when identity or object access is unavailable. Scheduled runs support `pinned` and `latest` selection; `pinned` is the default when an object version is available. No access key, secret key, session token, or presigned URL is persisted in the test spec or sent to the browser.

After authorization and metadata checks, preflight uses a temporary Pod in the selected namespace with the selected ServiceAccount to verify object and version read access. The server supplies an approved image and fixed verification command, sets a deadline, and collects only the result. The server deletes the exact Pod it created using a bounded cleanup context even if the request was canceled. It retries transient cleanup failures and reports unresolved failures with the Pod name. Only a successful preflight permits creation of a k6 workload.

Small inline and uploaded payloads continue to use workspace-scoped backend storage and a generated Kubernetes object, with an enforced aggregate size limit below the Kubernetes object limit. Larger uploaded files must be placed in S3.

**Alternative considered:** have the backend download every S3 object into a ConfigMap. This fails for large payloads, duplicates data in the API server, and makes scheduled refresh behavior expensive.

### 5. Centralize normalization and validation

A shared frontend normalizer will derive the review model and API request from `TestWizardDraft`. The backend remains authoritative and validates identifiers, alias uniqueness, source shape, size limits, S3 scope, ServiceAccount requirements, and mount collisions before creating any Kubernetes resources. Resource creation must be all-or-nothing, with cleanup of newly-created supporting objects on failure.

All new user-facing text is added to the existing locale dictionaries. The pages use logical CSS properties, keyboard-accessible section navigation, focus transfer on page changes, and the existing theme tokens.

## Risks / Trade-offs

- **[S3 permissions differ between backend and runner identity]** → Run both metadata and workload-identity preflight checks, identify which principal failed, and block launch until both required paths are valid.
- **[Editable code no longer matches selected options]** → Track dirty/stale states, display a persistent warning, revalidate extracted environment variables, and require explicit regeneration.
- **[Kubernetes object size is exceeded by local payloads]** → Enforce per-file and aggregate limits before launch and direct larger payloads to S3.
- **[Partial Kubernetes resources remain after a failed launch]** → Apply supporting resources in a tracked sequence and delete only resources created by the failed request.
- **[Legacy templates depend on six-step timing]** → Add compatibility normalization and regression tests for existing guided, combined, manual, scheduled, Job, and TestRun flows.
- **[S3 `latest` changes between review and execution]** → Show the policy prominently; default to a version-pinned object when S3 versioning provides a version ID.

## Migration Plan

1. Add the payload contract, validation, metadata/preflight endpoints, and Kubernetes rendering behind a server capability flag.
2. Add frontend draft normalization and the two-page shell while keeping payload submission disabled until the backend capability is detected.
3. Map existing `datasetFiles` selections to upload payload descriptors in the UI; keep backend legacy request support for one compatibility cycle.
4. Enable S3 payloads for selected environments, validate Job/TestRun/CronJob execution, then enable by default.
5. Remove the feature flag only after existing template and launch regression suites pass. Rollback disables the new UI and payload contract while legacy `datasetFiles` remains accepted.

## Open Questions

- What maximum sizes should apply to inline payloads, individual uploads, and their aggregate Kubernetes object?
- Which container image will be approved for the S3 init container, and is it already mirrored in each target account's ECR?
- Should `latest` be permitted in production namespaces, or must production runs always pin an S3 version?
- Should sensitive payload content be represented by a future Kubernetes Secret source rather than inline/upload sources?
