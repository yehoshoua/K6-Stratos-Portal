## ADDED Requirements

### Requirement: Supported payload sources
The system SHALL allow a test to define zero or more payloads from inline content, a workspace-scoped uploaded file, or a structured S3 object reference. Every payload SHALL have a stable identifier, unique safe alias, source descriptor, and server-derived mount path under `/payloads`.

#### Scenario: Add inline JSON payload
- **WHEN** a user adds valid inline JSON within the configured size limit
- **THEN** the system validates it, assigns a safe alias and mount path, and includes it in the review

#### Scenario: Add uploaded payload
- **WHEN** a user selects a completed workspace upload
- **THEN** the system references the upload by opaque file identifier rather than by a client-supplied filesystem path

#### Scenario: Add S3 payload
- **WHEN** a user supplies an allowed bucket, key, region, and optional version ID
- **THEN** the backend resolves metadata using short-lived AWS authorization and returns only non-secret metadata to the browser

### Requirement: Payload metadata and preview
The system SHALL show each payload's alias, source type, size, media type when known, mount path, and S3 version or ETag metadata when applicable. Text previews SHALL be escaped and size-capped; binary, oversized, or sensitive content MUST NOT be previewed.

#### Scenario: Preview a small text payload
- **WHEN** a non-sensitive text payload is within the preview limit
- **THEN** the review shows an escaped, truncated preview and the complete payload metadata

#### Scenario: Review a binary payload
- **WHEN** the payload is binary or exceeds the preview limit
- **THEN** the review shows metadata without fetching or rendering its content

### Requirement: Secure S3 authorization
The system MUST NOT accept or persist long-lived AWS credentials, session credentials, or presigned URLs as payload configuration. The backend SHALL authorize S3 references within the user's workspace and target scope, and runtime downloads SHALL use the selected ServiceAccount's EKS Pod Identity or IRSA credentials.

#### Scenario: S3 identity is ready
- **WHEN** both backend metadata access and runtime ServiceAccount access are authorized for the object
- **THEN** payload preflight succeeds without exposing credentials to the browser or generated script

#### Scenario: Verify access with the selected ServiceAccount
- **WHEN** an authorized user requests payload preflight and the backend metadata check succeeds
- **THEN** the system runs a short-lived verification Pod in the selected namespace with the selected ServiceAccount and checks read access to the requested S3 objects and versions
- **AND** the system uses a platform-approved image, enforces a deadline, and removes the Pod on success, failure, timeout, or cancellation
- **AND** the system does not start k6 or log credentials or payload contents during verification

#### Scenario: S3 object is unauthorized
- **WHEN** the backend role or runtime ServiceAccount cannot read the selected object
- **THEN** preflight fails with a localized, principal-specific error and no k6 Job, CronJob, or TestRun is created

#### Scenario: Credential-like input is submitted
- **WHEN** a payload request contains an AWS access key, secret key, session token, or presigned URL
- **THEN** the backend rejects the request and does not persist the sensitive value

### Requirement: Runtime payload mounting
The system SHALL make valid payloads available read-only to k6 at their declared `/payloads/<alias>` paths for Job, CronJob, and TestRun execution. S3 payloads SHALL be downloaded into an isolated payload volume before k6 starts; k6 SHALL NOT start when a required download fails.

#### Scenario: Run with mixed payload sources
- **WHEN** a test contains valid uploaded and S3 payloads
- **THEN** the created workload prepares both sources, mounts them read-only at unique paths, and starts k6 only after all required payloads are ready

#### Scenario: S3 download fails
- **WHEN** the runtime identity cannot download a required object or object integrity validation fails
- **THEN** the init phase fails, k6 does not start, and the run exposes a diagnosable payload preparation error without credentials

#### Scenario: Scheduled payload version policy
- **WHEN** a scheduled test uses a versioned S3 object with `pinned` policy
- **THEN** every execution requests the recorded version ID rather than the latest object

### Requirement: Payload validation and limits
The backend SHALL enforce source-specific size limits, safe aliases, unique mount paths, allowed media rules, workspace ownership, S3 scope, and aggregate Kubernetes object limits before creating supporting resources.

#### Scenario: Duplicate alias
- **WHEN** two payload descriptors resolve to the same alias or mount path
- **THEN** the backend rejects the request with a field-specific validation error

#### Scenario: Local payload exceeds limit
- **WHEN** inline or uploaded payload content would exceed a configured per-file or aggregate Kubernetes object limit
- **THEN** the system blocks launch and instructs the user to use S3

#### Scenario: Path traversal attempt
- **WHEN** an alias, upload reference, bucket, or key attempts to escape its allowed logical scope
- **THEN** the backend rejects the descriptor before reading data or creating resources

### Requirement: Legacy dataset compatibility
The backend SHALL continue to accept the existing `datasetFiles` field during the migration period and SHALL normalize valid entries to upload payload descriptors mounted compatibly for existing scripts.

#### Scenario: Legacy request
- **WHEN** an existing client submits only `datasetFiles`
- **THEN** the backend validates the workspace-scoped files and mounts them at the legacy-compatible dataset paths without requiring the new `payloads` field

