## Why

The current test wizard spreads configuration and script authoring across too many interactions, making it difficult to understand the final test before launch. A two-step experience with a complete review surface and reusable payload sources will make test creation faster, safer, and suitable for data-driven scenarios.

## What Changes

- Replace the current wizard flow with two explicit steps: a single configuration page for all test options, followed by a complete review page.
- Show the selected target, execution settings, stages, chaos/AWS options, environment variables, payloads, and generated k6 JavaScript together in the review step.
- Keep the generated JavaScript editable in the review step and preserve user edits while navigating back and forth, with an explicit way to regenerate it from the selected options.
- Add payload management for inline text/JSON, uploaded files, and S3 objects, including validation, preview metadata, and script bindings.
- Resolve S3 payloads through the backend using the platform's existing AWS role model; never expose long-lived AWS credentials or payload secrets to the browser.
- Validate the full configuration before launch and present field-level errors in both the configuration and review steps.
- Add localized, accessible UI copy and responsive layouts for the supported locales and themes.

## Capabilities

### New Capabilities

- `two-step-test-wizard`: Defines the two-step authoring and review workflow, editable generated JavaScript, navigation behavior, validation, and launch readiness.
- `test-payload-sources`: Defines payload creation, upload and S3 selection, metadata/preview behavior, script bindings, secure retrieval, and execution-time mounting.

### Modified Capabilities

None. The repository does not currently contain baseline capability specifications for this behavior.

## Impact

- Frontend wizard components, combined-test utilities, localization dictionaries, tests, and responsive styles.
- Backend test-run request contracts, validation, S3 access through assumed roles, Kubernetes resource generation, and audit/error handling.
- Kubernetes Jobs/TestRun resources used to mount or retrieve payload data for k6 execution.
- Existing saved templates and test creation flows require compatibility handling so configurations without payloads continue to work unchanged.
