## 1. Payload Contract and Validation

- [x] 1.1 Define versioned backend request types for inline, upload, and S3 payload descriptors while retaining `datasetFiles` compatibility
- [x] 1.2 Implement server-side normalization for aliases, `/payloads` mount paths, legacy datasets, and S3 pinned/latest version policies
- [x] 1.3 Add authoritative validation for source shape, workspace ownership, safe names, duplicate paths, size limits, S3 scope, and credential-like input rejection
- [x] 1.4 Add unit tests for valid mixed sources and rejection of traversal, duplicates, oversized local data, foreign uploads, credentials, and malformed S3 references

## 2. S3 Metadata and Preflight

- [x] 2.1 Add a scoped S3 payload metadata service using the platform STS role path and return only safe object metadata
- [x] 2.2 Add an authenticated metadata/preflight endpoint with workspace, cluster, namespace, and operation authorization checks
- [x] 2.3 Verify S3 object and version access from a temporary Pod with the selected ServiceAccount, clean up on all outcomes, and distinguish backend-role versus runtime-identity errors
- [x] 2.4 Add mocked AWS and authorization tests for allowed, missing, versioned, cross-scope, and denied S3 objects without logging secrets

## 3. Kubernetes Payload Rendering

- [x] 3.1 Render bounded inline and uploaded payloads into supporting Kubernetes resources with read-only mounts and aggregate object-size enforcement
- [x] 3.2 Render an approved S3 download init container, `emptyDir` volume, version policy, and read-only k6 mounts for Job and CronJob resources
- [x] 3.3 Extend TestRun resource generation with equivalent payload preparation and ServiceAccount behavior supported by the installed CRD
- [x] 3.4 Make supporting-resource creation transactional and clean up only newly-created resources after a failed workload creation
- [x] 3.5 Add Kubernetes object tests for mixed sources, mount collisions, failed downloads, Job/CronJob/TestRun parity, and legacy `/datasets` compatibility

## 4. Frontend Draft Model

- [x] 4.1 Introduce typed `TestWizardDraft`, payload descriptor, review model, and section-validation types
- [x] 4.2 Extract current wizard defaults, template application, environment reconciliation, and request building into pure normalization utilities
- [x] 4.3 Implement generated/review script state with dirty and stale tracking, explicit confirmed regeneration, and exact submitted-script selection
- [x] 4.4 Add unit tests covering existing guided, combined, manual, scheduled, Job, and TestRun drafts plus back-navigation and script override preservation

## 5. Two-Page Wizard UI

- [x] 5.1 Replace the six top-level steps with accessible `configure` and `review` page navigation while retaining specialized editors as configuration sections
- [x] 5.2 Build a single configuration layout containing template/mode, target, actions, load/chaos options, resources, schedule, environment, and payload sections
- [x] 5.3 Add section-level error summaries, focus/scroll routing, and review-to-configuration edit links
- [x] 5.4 Build the complete review cards for effective target, execution, actions, resources, environment value sources, and payload metadata
- [x] 5.5 Add the editable final JavaScript window, stale override warning, environment-variable reconciliation, and regenerate confirmation
- [x] 5.6 Verify responsive desktop/mobile layouts, logical CSS properties, light/dark themes, keyboard flow, focus transfer, and screen-reader step semantics

## 6. Payload Authoring UI

- [x] 6.1 Add payload list and editor controls for inline text/JSON, workspace uploads, and structured S3 bucket/key/version references
- [x] 6.2 Integrate upload selection through opaque file identifiers and enforce client-side per-source and aggregate limits before review
- [x] 6.3 Integrate S3 metadata and identity preflight with loading, denied, missing, and version-policy states
- [x] 6.4 Add safe text preview, binary/oversized preview suppression, source metadata, aliases, and generated script paths to review
- [x] 6.5 Add component tests for create/edit/remove, duplicate aliases, source switching, S3 errors, preview safety, and mixed payload sources

## 7. Localization, Security, and Compatibility

- [x] 7.1 Add every new label, validation error, warning, and action to all registered locale dictionaries and verify Hebrew RTL rendering
- [x] 7.2 Ensure review summaries, browser state, telemetry, audit events, and error logs mask secret environment values and never include AWS credentials or retrieval tokens
- [x] 7.3 Add capability negotiation/feature flags so the new UI and S3 controls activate only against a compatible backend
- [x] 7.4 Add migration tests proving existing templates and `datasetFiles` clients retain their current behavior during the compatibility period

## 8. End-to-End Verification and Rollout

- [x] 8.1 Add browser tests for a complete two-page launch, back-navigation, editable script submission, validation routing, and responsive behavior
- [x] 8.2 Add integration tests for inline/upload payload launch and mocked S3 payload preparation across Job, CronJob, and TestRun
- [ ] 8.3 Validate real-cluster S3 execution with an approved init image and EKS Pod Identity/IRSA in a non-production namespace
- [x] 8.4 Document payload limits, S3 IAM requirements, version policies, mount paths, k6 `open()` usage, rollout controls, and rollback steps
- [ ] 8.5 Enable the feature in staged environments, monitor payload preparation failures and cleanup, then remove the temporary flag after acceptance
