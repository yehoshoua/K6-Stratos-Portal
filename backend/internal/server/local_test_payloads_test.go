package server

import (
	"encoding/json"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"
)

func TestLocalPayloadValidation(t *testing.T) {
	cases := []struct {
		name   string
		source testPayloadSource
	}{
		{"invalid JSON", testPayloadSource{Type: "inline", Content: ptr.To("{"), MediaType: "application/json"}},
		{"oversized inline source", testPayloadSource{Type: "inline", Content: ptr.To(strings.Repeat("a", maxInlineTestPayloadBytes+1))}},
		{"credential fields", testPayloadSource{Type: "inline", Content: ptr.To(`{"aws_session_token":"value"}`)}},
		{"file path", testPayloadSource{Type: "upload", FileID: "../other/file.json"}},
		{"foreign file", testPayloadSource{Type: "upload", FileID: payloadUploadID("other", "file.json")}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := localTestPayloadBytes("default", tc.source); err == nil {
				t.Fatal("expected an invalid payload to be rejected")
			}
		})
	}
	if err := json.Unmarshal([]byte(`{"id":"test","alias":"file","source":{"type":"s3","accessKeyId":"ignored"}}`), new(testPayload)); err == nil {
		t.Fatal("unknown credential field was accepted")
	}
}

func TestMixedPayloadMounts(t *testing.T) {
	payloads, err := normalizeTestPayloads(workloadRequest{PayloadVersion: 1, Payloads: []testPayload{
		{ID: "local", Alias: "local.json", Source: testPayloadSource{Type: "inline", Content: ptr.To("{}"), MediaType: "application/json"}},
		{ID: "remote", Alias: "remote.json", Source: testPayloadSource{Type: "s3", Bucket: "test-data", Key: "remote.json", Region: "eu-west-1", VersionID: "v1"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	data, err := resolveLocalTestPayloads("default", payloads)
	if err != nil || string(data["local.json"]) != "{}" {
		t.Fatalf("unexpected local data: %v, %v", data, err)
	}
	localVolume, mounts := localPayloadMount("fixtures", payloads)
	volume, remoteMounts, init := s3PayloadMounts("approved-image", payloads[1:])
	mounts = append(mounts, remoteMounts...)
	if len(mounts) != 2 || !mounts[0].ReadOnly || !mounts[1].ReadOnly || mounts[0].MountPath != "/payloads/local.json" || mounts[1].MountPath != "/payloads/remote.json" {
		t.Fatalf("unexpected mounts: %#v", mounts)
	}
	runner := map[string]interface{}{"serviceAccountName": "runner"}
	spec := map[string]interface{}{"runner": runner}
	if err := appendTestRunPayloadMounts(spec, []corev1.Volume{localVolume, volume}, mounts, init); err != nil {
		t.Fatal(err)
	}
	if len(runner["initContainers"].([]interface{})) != 1 || len(runner["volumeMounts"].([]interface{})) != 2 {
		t.Fatalf("TestRun did not receive all payload resources: %#v", runner)
	}
	if err := appendTestRunPayloadMounts(spec, []corev1.Volume{localVolume, volume}, mounts, init); err == nil {
		t.Fatal("mount collision was not rejected")
	}
}
