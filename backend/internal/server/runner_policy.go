package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/utils/ptr"
)

const (
	defaultRunnerAccount = "stratos-load-runner"
	defaultRunnerImage   = "grafana/k6@sha256:2cd9cd09e4119340a122aaf06f30cf3009c19db23b87954909fba0d3eda58e08"
	defaultStarterImage  = "ghcr.io/grafana/k6-operator@sha256:cc530bc90311d11f16549b6ee517d96d3b5f4e8e4ae99a20242edcbdb3f06304"
)

var digestImage = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[0-9a-f]{64}$`)

type runnerGrant struct {
	Cluster        string              `json:"cluster"`
	Namespace      string              `json:"namespace"`
	ServiceAccount string              `json:"serviceAccount"`
	Images         []string            `json:"images"`
	SecretKeys     map[string][]string `json:"secretKeys"`
	KubernetesAPI  bool                `json:"kubernetesAPI"`
}

func targetRunnerGrants(clusterID, namespace string) ([]runnerGrant, error) {
	raw := os.Getenv("STRATOS_RUNNER_GRANTS")
	if raw == "" {
		return nil, nil
	}
	var grants []runnerGrant
	if err := json.Unmarshal([]byte(raw), &grants); err != nil {
		return nil, errors.New("invalid platform runner configuration")
	}
	seen := make(map[string]bool)
	matches := make([]runnerGrant, 0)
	for _, grant := range grants {
		if grant.Cluster != clusterID || grant.Namespace != namespace {
			continue
		}
		if len(validation.IsDNS1123Subdomain(grant.ServiceAccount)) > 0 || seen[grant.ServiceAccount] ||
			(grant.ServiceAccount == defaultRunnerAccount && grant.KubernetesAPI) {
			return nil, errors.New("invalid platform runner account configuration")
		}
		seen[grant.ServiceAccount] = true
		matches = append(matches, grant)
	}
	return matches, nil
}

func runnerPermission(clusterID, namespace, account string) (runnerGrant, error) {
	grants, err := targetRunnerGrants(clusterID, namespace)
	if err != nil {
		return runnerGrant{}, err
	}
	if account == "" {
		account = defaultRunnerAccount
	}
	for _, grant := range grants {
		if grant.ServiceAccount == account {
			return grant, nil
		}
	}
	if account == defaultRunnerAccount {
		return runnerGrant{ServiceAccount: account}, nil
	}
	return runnerGrant{}, errors.New("service account is not approved for this test destination")
}

func restrictedPodContext() *corev1.PodSecurityContext {
	return &corev1.PodSecurityContext{
		RunAsNonRoot:   ptr.To(true),
		RunAsUser:      ptr.To(int64(12345)),
		SeccompProfile: &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault},
	}
}

func restrictedContainerContext() *corev1.SecurityContext {
	return &corev1.SecurityContext{
		AllowPrivilegeEscalation: ptr.To(false),
		Capabilities:             &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}},
	}
}

func onlyFields[T any](values map[string]T, allowed ...string) bool {
	for name := range values {
		if !slices.Contains(allowed, name) {
			return false
		}
	}
	return true
}

func checkOutputArguments(value string) error {
	parts := strings.Fields(value)
	if len(parts) == 0 {
		return nil
	}
	if len(parts) != 2 || parts[0] != "--out" {
		return errors.New("use a single --out option without credentials")
	}
	kind, destination, hasDestination := strings.Cut(parts[1], "=")
	if kind == "experimental-prometheus-rw" && !hasDestination {
		return nil
	}
	u, err := url.Parse(destination)
	if (kind != "influxdb" && kind != "experimental-prometheus-rw") || err != nil || u.Hostname() == "" ||
		(u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.ForceQuery ||
		u.RawQuery != "" || u.Fragment != "" || strings.Contains(destination, "#") {
		return errors.New("use an approved HTTP(S) metrics output without credentials, query or fragment")
	}
	return nil
}

func approveRunnerEnvironment(grant runnerGrant, env []corev1.EnvVar) error {
	for _, item := range env {
		if item.Name == "" || len(validation.IsEnvVarName(item.Name)) != 0 {
			return errors.New("invalid runner environment name")
		}
		if item.ValueFrom == nil {
			continue
		}
		source := item.ValueFrom
		if item.Value != "" || source.ConfigMapKeyRef != nil || source.ResourceFieldRef != nil {
			return errors.New("runner environment source is not approved")
		}
		if source.FieldRef != nil && source.SecretKeyRef == nil && item.Name == "STRATOS_RUN_ID" &&
			source.FieldRef.FieldPath == "metadata.labels['job-name']" &&
			(source.FieldRef.APIVersion == "" || source.FieldRef.APIVersion == "v1") {
			continue
		}
		if source.FieldRef == nil && source.SecretKeyRef != nil {
			ref := source.SecretKeyRef
			if slices.Contains(grant.SecretKeys[ref.Name], ref.Key) {
				continue
			}
		}
		return errors.New("runner environment source is not approved")
	}
	return nil
}

func approvedRunnerImage(cluster *ClusterConfig, grant runnerGrant, image string) (string, error) {
	image = strings.TrimSpace(image)
	if image == "" || image == "grafana/k6" || image == "grafana/k6:latest" || image == defaultRunnerImage {
		return defaultRunnerImage, nil
	}
	if slices.Contains(grant.Images, image) && digestImage.MatchString(image) {
		return image, nil
	}
	image = resolveClusterImage(image, cluster)
	if digestImage.MatchString(image) && slices.Contains(grant.Images, image) {
		return image, nil
	}
	return "", errors.New("runner image must match an approved digest for this account and destination")
}

// Apply the same input contract before preflight and execution. Pod definitions and
// mounts are generated by Stratos, so the incoming spec never supplies those fields.
func normalizeRunnerRequest(cluster *ClusterConfig, namespace string, workload *workloadRequest) (runnerGrant, error) {
	if cluster == nil {
		return runnerGrant{}, errors.New("cluster not found")
	}
	kind := strings.ToLower(strings.TrimSpace(workload.ResourceKind))
	if kind == "" {
		kind = "testrun"
	}
	if !slices.Contains([]string{"testrun", "job", "cronjob"}, kind) {
		return runnerGrant{}, errors.New("unsupported test resource kind")
	}
	workload.ResourceKind = kind
	spec := workload.Spec
	if !onlyFields(spec, "parallelism", "script", "runner", "starter", "arguments", "separate") {
		return runnerGrant{}, errors.New("unsupported test spec fields")
	}
	runner, validRunner := spec["runner"].(map[string]any)
	if (spec["runner"] != nil && !validRunner) || !onlyFields(runner, "image", "serviceAccountName", "resources", "env") {
		return runnerGrant{}, errors.New("unsupported runner settings")
	}
	account, ok := runner["serviceAccountName"].(string)
	if runner["serviceAccountName"] != nil && !ok {
		return runnerGrant{}, errors.New("invalid runner service account")
	}
	if spec["starter"] != nil {
		starter, ok := spec["starter"].(map[string]any)
		starterAccount, accountOK := starter["serviceAccountName"].(string)
		if !ok || !accountOK || !onlyFields(starter, "serviceAccountName") || starterAccount != account {
			return runnerGrant{}, errors.New("custom starter settings are not allowed")
		}
	}
	grant, err := runnerPermission(cluster.ID, namespace, account)
	if err != nil {
		return grant, err
	}
	image, ok := runner["image"].(string)
	if runner["image"] != nil && !ok {
		return grant, errors.New("invalid runner image")
	}
	image, err = approvedRunnerImage(cluster, grant, image)
	if err != nil {
		return grant, err
	}
	args, ok := spec["arguments"].(string)
	if spec["arguments"] != nil && !ok {
		return grant, errors.New("invalid output arguments")
	}
	if err := checkOutputArguments(args); err != nil {
		return grant, err
	}
	env, err := decodeRunnerEnvironment(runner["env"])
	if err != nil {
		return grant, err
	}
	if err := approveRunnerEnvironment(grant, env); err != nil {
		return grant, err
	}
	if workload.ScriptContent == "" && spec["script"] == nil {
		return grant, errors.New("a test script or approved ConfigMap is required")
	}
	if script, ok := spec["script"].(map[string]any); spec["script"] != nil {
		cm, cmOK := script["configMap"].(map[string]any)
		name, nameOK := cm["name"].(string)
		file, fileOK := cm["file"].(string)
		if !ok || !cmOK || !nameOK || !fileOK || !onlyFields(script, "configMap") || !onlyFields(cm, "name", "file") ||
			len(validation.IsDNS1123Subdomain(name)) != 0 || len(validation.IsConfigMapKey(file)) != 0 ||
			path.Base(file) != file || file == "." || file == ".." {
			return grant, errors.New("only a named ConfigMap script and file are supported")
		}
	}
	parallelism := 1
	if value, exists := spec["parallelism"]; exists {
		switch number := value.(type) {
		case float64:
			if number != float64(int(number)) {
				return grant, errors.New("parallelism must be a whole number")
			}
			parallelism = int(number)
		case int:
			parallelism = number
		case int32:
			parallelism = int(number)
		case int64:
			parallelism = int(number)
		default:
			return grant, errors.New("invalid parallelism")
		}
	}
	if parallelism < 1 || parallelism > 20 {
		return grant, errors.New("parallelism must be between 1 and 20")
	}
	limits, err := runnerLimits(runner["resources"])
	if err != nil {
		return grant, err
	}
	if spec == nil {
		spec = make(map[string]any)
	}
	workload.Spec = spec
	delete(spec, "starter")
	spec["parallelism"] = int64(parallelism)
	spec["runner"] = map[string]any{
		"image": image, "serviceAccountName": grant.ServiceAccount,
		"resources": map[string]any{"limits": limits}, "env": runner["env"],
	}
	return grant, nil
}

func decodeRunnerEnvironment(value any) ([]corev1.EnvVar, error) {
	if value == nil {
		return nil, nil
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil, errors.New("invalid runner environment")
	}
	var env []corev1.EnvVar
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&env); err != nil {
		return nil, errors.New("invalid runner environment")
	}
	return env, nil
}

func runnerLimits(value any) (map[string]any, error) {
	result := map[string]any{"cpu": "1", "memory": "512Mi"}
	if value == nil {
		return result, nil
	}
	resources, ok := value.(map[string]any)
	limits, limitsOK := resources["limits"].(map[string]any)
	if !ok || !onlyFields(resources, "limits") || (resources["limits"] != nil && !limitsOK) || !onlyFields(limits, "cpu", "memory") {
		return nil, errors.New("only runner CPU and memory limits are supported")
	}
	for name, value := range limits {
		raw, ok := value.(string)
		if !ok {
			return nil, fmt.Errorf("invalid runner %s limit", name)
		}
		if raw == "" {
			continue
		}
		quantity, err := resource.ParseQuantity(raw)
		maximum := resource.MustParse(map[string]string{"cpu": "8", "memory": "8Gi"}[name])
		if err != nil || quantity.Sign() <= 0 || quantity.Cmp(maximum) > 0 {
			return nil, fmt.Errorf("invalid or excessive runner %s limit", name)
		}
		result[name] = quantity.String()
	}
	return result, nil
}

func secureTestRunSpec(spec map[string]any, grant runnerGrant) {
	runner := spec["runner"].(map[string]any)
	runner["automountServiceAccountToken"] = fmt.Sprint(grant.KubernetesAPI)
	runner["securityContext"] = restrictedPodContext()
	runner["containerSecurityContext"] = restrictedContainerContext()
	runner["metadata"] = map[string]any{"labels": runnerPodLabels()}
	for name, value := range runner {
		if value == nil {
			delete(runner, name)
		}
	}
	spec["starter"] = map[string]any{
		"image": defaultStarterImage, "serviceAccountName": defaultRunnerAccount,
		"automountServiceAccountToken": "false", "securityContext": restrictedPodContext(),
		"containerSecurityContext": restrictedContainerContext(),
		"metadata":                 map[string]any{"labels": runnerPodLabels()},
	}
	// Unstructured Kubernetes data must contain JSON-compatible values.
	for _, container := range []map[string]any{runner, spec["starter"].(map[string]any)} {
		for _, field := range []string{"securityContext", "containerSecurityContext", "metadata"} {
			data, _ := json.Marshal(container[field])
			var value map[string]any
			_ = json.Unmarshal(data, &value)
			container[field] = value
		}
	}
}
