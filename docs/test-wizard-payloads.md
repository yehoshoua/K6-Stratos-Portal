# k6 test wizard payloads

Configure the test and its data on the first screen. On the review screen, check the target, environment variable names, payload paths, and JavaScript. Launch uses the script shown in the editor. Going back keeps the script edits. Regenerating the script replaces them after confirmation.

| Source | Runner path | Limits |
| --- | --- | --- |
| Inline text or JSON | `/payloads/<alias>` | 128 KiB per entry |
| Workspace upload | `/payloads/<filename>` | 256 KiB per file |
| S3 object | `/payloads/<alias>` | 64 MiB per object, up to 16 objects |
| Legacy dataset | `/datasets/<filename>` | Existing dataset rules |

Inline data and workspace uploads share a 512 KiB limit. Aliases must be unique within a test. For example, add `orders.json` and read it during k6 initialization:

```js
const orders = JSON.parse(open("/payloads/orders.json"));
```

## Enable S3 on a target

Set `STRATOS_S3_PAYLOAD_IMAGE` to an approved image with AWS CLI v2 and `/bin/sh`. The image must be pullable in the target namespace and compatible with its Pod Security policy. Configure `STRATOS_S3_PAYLOAD_GRANTS` as a JSON array of explicit target and object scopes:

```json
[
  {
    "workspace": "qa",
    "cluster": "qa-eks",
    "namespace": "load-tests",
    "serviceAccount": "k6-payload-reader",
    "bucket": "example-test-fixtures",
    "region": "eu-west-1",
    "prefix": "orders/",
    "owner": "123456789012"
  }
]
```

Use a directory prefix ending in `/`. The backend AWS role needs permission to read metadata for those objects. Associate the selected ServiceAccount with an EKS Pod Identity or IRSA role that can read the same objects. Grant `s3:GetObjectVersion` for pinned versions and `kms:Decrypt` on the relevant key if the runtime reads SSE-KMS objects. The platform's Kubernetes identity needs permission to create, get, and delete the temporary verification Pod in the allowed namespace.

**Check S3 access** verifies access with the selected ServiceAccount and shows metadata in the recap, along with the selected version. Launch verifies access again before creating the k6 workload. The verification Pod has a deadline and the server requests deletion even if the browser cancels. A cleanup failure blocks launch and reports the Pod name.

The wizard uses the available immutable version by default. You can enter an explicit version or opt into the latest object. With the latest option, subsequent scheduled runs can read different data. Job and CronJob runners download the object before starting k6. Distributed runs require an installed k6 Operator that supports TestRun runner init containers, volumes, and mounts. Validate these capabilities in a non-production namespace before rollout. See [Grafana's TestRun configuration guide](https://grafana.com/docs/k6/latest/set-up/set-up-distributed-k6/usage/configure-testrun-crd/).

## Roll back S3 availability

Remove the affected target from `STRATOS_S3_PAYLOAD_GRANTS` or unset `STRATOS_S3_PAYLOAD_IMAGE`, then restart the backend. Existing CronJobs retain the payload configuration in their Pod templates. Suspend those schedules separately if they must stop fetching S3 data.
