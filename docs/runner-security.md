# Roll out the S01–S05 security changes

## Approve a test destination

1. Pick a dedicated Kubernetes namespace for each team's runners. Save it in the cluster's namespace allowlist in **Settings**. Administrative namespace discovery still works separately when the allowlist is empty.
2. Apply the main deployment manifest to update the old cluster role to discovery only. In each approved namespace, replace `__TARGET_NAMESPACE__` in [portal-rbac.yaml](../k8s-rbac/portal-rbac.yaml) and apply it. This creates the default `stratos-load-runner` ServiceAccount without Kubernetes API privileges. On remote clusters, bind the role to the actual identity used by the portal. If you applied the previous standalone RBAC example, retire its `k6-stratum-portal-global-binding` after confirming the replacement discovery and namespaced leader election roles.
3. Enable namespace admission with Pod Security Standards `restricted` and apply [runner-network-policy.yaml](../k8s-rbac/runner-network-policy.yaml). Set the target namespace and replace `__K6_OPERATOR_NAMESPACE__`, `__K6_OPERATOR_APP_NAME__` and `__K6_OPERATOR_RELEASE__` with the controller Deployment's namespace and selector values. If the Deployment uses different label keys, copy its exact selector into the controller peer. The controller needs TCP 6565 from those pods to check the TestRun services before starting the runners. Adjust the DNS selector and add narrow egress permits for approved destinations before launch. Add telemetry, S3/STS or Kubernetes API egress only for runners that need those destinations. Confirm the CNI enforces NetworkPolicy. Check operator-generated pods against the target admission policy, especially distributed S3 runs. Some operator versions lack a security-context field for injected init containers. These installations need a compatible operator or platform-side restrictions and defaulting for those init containers before using distributed S3.
4. For S3 payloads, apply [s3-preflight-rbac.yaml](../k8s-rbac/s3-preflight-rbac.yaml) to the same namespace. Configure the probe image by digest and the existing scoped [S3 grants](test-wizard-payloads.md).

The portal uses a digest-pinned Grafana k6 runner and k6 Operator starter by default. Custom runner accounts, images and Secret references must be approved for the exact destination. Set `STRATOS_RUNNER_GRANTS` on the backend, for example through the optional `stratos-runner-policy` ConfigMap. A normal account can run without extra grants. The following example lets the dedicated load runner read one key through a Kubernetes Secret reference:

```json
[
  {
    "cluster": "qa-eks",
    "namespace": "load-tests",
    "serviceAccount": "stratos-load-runner",
    "secretKeys": {"api-auth": ["token"]}
  }
]
```

To enable a custom xk6 runner, add its approved digest under `images` in the corresponding grant. Keep chaos in a dedicated target with its own account and RBAC. A separately approved account can request Kubernetes API token mounting with `kubernetesAPI: true`. For target discovery, label only approved application pod templates with `stratos.io/chaos-target=true`. The discovery label enables display of pod metadata. Log and metric access still requires a portal-owned execution.

## Bring existing resources forward

New resources are marked with `app.kubernetes.io/managed-by=stratos`. Existing resources with only the legacy `k6s` label require an administrator's review. To retain access to an existing script, label the specific, reviewed ConfigMap with the ownership label. Use the same procedure for individual existing execution records when users still need to inspect or stop them. Reserve this label for the portal and trusted Kubernetes operators in these namespaces. The portal checks the Job controller UID before exposing a pod's logs.

Pause legacy CronJobs during rollout and recreate them through the wizard. This ensures their pods use the new identity, image, and network settings. For distributed TestRuns with S3 inputs, start a fresh run through the wizard so the current objects and permissions can be checked again. A Job or CronJob can reuse a saved S3 reference when its current grants still allow it.

## Migrate defaults and verify the rollout

Stop writers from the previous release before starting the updated backend. At startup it moves legacy settings to an encrypted archive and retains supported nonsecret output and image settings. Editors and viewers get metadata about the default output. Administrators can configure it. Set credentials through approved Secret references. Any sensitive values previously saved or returned in defaults may also exist in historical backups, database journals, logs or clients. Inventory and rotate those values according to the platform's retention and incident procedures.

Docker Compose publishes Caddy on ports 80 and 443. The frontend and API listen only on the internal Compose network. For standalone development, use the separate commands in the README. Production ingress should use valid HTTPS certificates and preserve the security headers.

In staging, launch a small Job and a TestRun in an approved namespace. Verify the effective service account and image digest, read the logs as a Viewer, and stop a running execution as an Editor. Check that an unrelated pod or workload in the namespace is inaccessible through the portal, that the portal service account has no write permissions outside the target namespaces, and that only the HTTPS entry point is reachable remotely.
