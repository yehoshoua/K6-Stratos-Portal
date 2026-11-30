package server

import "testing"

func TestNormalizeTestPayloadsMountsAndVersion(t *testing.T) {
	request := workloadRequest{
		PayloadVersion: 1,
		Payloads: []testPayload{
			{ID: "input", Alias: "orders.json", Source: testPayloadSource{Type: "s3", VersionID: "example-version"}},
		},
		DatasetFiles: []string{"orders.json"},
	}
	payloads, err := normalizeTestPayloads(request)
	if err != nil {
		t.Fatal(err)
	}
	if len(payloads) != 2 || payloads[0].MountPath != "/payloads/orders.json" ||
		payloads[1].MountPath != "/datasets/orders.json" || payloads[0].Source.VersionMode != "pinned" {
		t.Fatalf("unexpected normalized descriptors: %#v", payloads)
	}
	if request.Payloads[0].Source.VersionMode != "" {
		t.Fatal("normalization mutated the request")
	}
}

func TestNormalizeTestPayloadsRejectsInvalidDescriptors(t *testing.T) {
	valid := testPayload{ID: "input", Alias: "orders.json"}
	tests := []struct {
		name    string
		version int
		inputs  []testPayload
	}{
		{"missing version", 0, []testPayload{valid}},
		{"unknown version", 2, []testPayload{valid}},
		{"unsafe alias", 1, []testPayload{{ID: "input", Alias: "../orders.json"}}},
		{"duplicate alias", 1, []testPayload{valid, {ID: "second", Alias: valid.Alias}}},
		{"duplicate ID", 1, []testPayload{valid, {ID: valid.ID, Alias: "other.json"}}},
		{"mutable pin", 1, []testPayload{{ID: "input", Alias: "orders.json", Source: testPayloadSource{Type: "s3", VersionMode: "pinned", VersionID: "null"}}}},
		{"latest with version", 1, []testPayload{{ID: "input", Alias: "orders.json", Source: testPayloadSource{Type: "s3", VersionMode: "latest", VersionID: "some-version"}}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := normalizeTestPayloads(workloadRequest{PayloadVersion: test.version, Payloads: test.inputs}); err == nil {
				t.Fatal("expected normalization to fail")
			}
		})
	}
}
