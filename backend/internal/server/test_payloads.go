package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"strings"
)

const testPayloadVersion = 1
const maxTestPayloads = 64
const testPayloadMountRoot = "/payloads"
const legacyDatasetMountRoot = "/datasets"

var safePayloadName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$`)

type testPayload struct {
	ID     string            `json:"id"`
	Alias  string            `json:"alias"`
	Source testPayloadSource `json:"source"`
}

func (payload *testPayload) UnmarshalJSON(data []byte) error {
	type descriptor testPayload
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	return decoder.Decode((*descriptor)(payload))
}

type testPayloadSource struct {
	Type        string  `json:"type"`
	Content     *string `json:"content,omitempty"`
	Encoding    string  `json:"encoding,omitempty"`
	MediaType   string  `json:"mediaType,omitempty"`
	FileID      string  `json:"fileId,omitempty"`
	Bucket      string  `json:"bucket,omitempty"`
	Key         string  `json:"key,omitempty"`
	Region      string  `json:"region,omitempty"`
	VersionID   string  `json:"versionId,omitempty"`
	VersionMode string  `json:"versionPolicy,omitempty"`
	BucketOwner string  `json:"-"`
}

type normalizedTestPayload struct {
	testPayload
	MountPath string
}

func normalizeTestPayloads(request workloadRequest) ([]normalizedTestPayload, error) {
	if len(request.Payloads) > maxTestPayloads {
		return nil, fmt.Errorf("a test cannot contain more than %d payloads", maxTestPayloads)
	}
	if request.PayloadVersion != 0 || len(request.Payloads) != 0 {
		if request.PayloadVersion != testPayloadVersion {
			return nil, fmt.Errorf("unsupported payloadVersion")
		}
	}

	payloads := make([]normalizedTestPayload, 0, len(request.Payloads)+len(request.DatasetFiles))
	ids := make(map[string]bool, len(request.Payloads))
	paths := make(map[string]bool, cap(payloads))
	for i, payload := range request.Payloads {
		if !safePayloadName.MatchString(payload.ID) || ids[payload.ID] {
			return nil, fmt.Errorf("payloads[%d].id must be safe and unique", i)
		}
		if !safePayloadName.MatchString(payload.Alias) {
			return nil, fmt.Errorf("payloads[%d].alias must be a safe filename", i)
		}
		mount := path.Join(testPayloadMountRoot, payload.Alias)
		if paths[mount] {
			return nil, fmt.Errorf("payloads[%d].alias must be unique", i)
		}
		if payload.Source.Type == "s3" {
			if err := normalizeS3Version(&payload.Source); err != nil {
				return nil, fmt.Errorf("payloads[%d].source: %w", i, err)
			}
		}
		ids[payload.ID] = true
		paths[mount] = true
		payloads = append(payloads, normalizedTestPayload{testPayload: payload, MountPath: mount})
	}
	for _, name := range request.DatasetFiles {
		if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\\x00") {
			return nil, fmt.Errorf("invalid dataset filename")
		}
		mount := path.Join(legacyDatasetMountRoot, name)
		if paths[mount] {
			continue
		}
		paths[mount] = true
		payloads = append(payloads, normalizedTestPayload{
			testPayload: testPayload{Alias: name, Source: testPayloadSource{Type: "legacy-upload", FileID: name}},
			MountPath:   mount,
		})
	}
	return payloads, nil
}

func normalizeS3Version(source *testPayloadSource) error {
	if source.VersionMode == "" && source.VersionID != "" {
		source.VersionMode = "pinned"
	}
	switch source.VersionMode {
	case "":
		// Resolve the default from object metadata before launch.
	case "latest":
		if source.VersionID != "" {
			return fmt.Errorf("latest cannot include a versionId")
		}
	case "pinned":
		if source.VersionID == "" || source.VersionID == "null" {
			return fmt.Errorf("pinned requires an immutable versionId")
		}
	default:
		return fmt.Errorf("invalid versionPolicy")
	}
	return nil
}
