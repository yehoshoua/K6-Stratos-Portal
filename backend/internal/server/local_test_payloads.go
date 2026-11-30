package server

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
)

const (
	maxLocalTestPayloadBytes  = 256 << 10
	maxInlineTestPayloadBytes = 128 << 10
	maxLocalTestPayloadTotal  = 512 << 10
	localPayloadVolumeName    = "stratos-local-payloads"
)

var uploadPayloadIDPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
var awsCredentialMarker = regexp.MustCompile(`(?i)(?:AKIA|ASIA)[A-Z0-9]{16}|x-amz-(?:credential|signature|security-token)|aws[_-]?(?:secret[_-]?access[_-]?key|session[_-]?token|access[_-]?key[_-]?id)`)

func payloadUploadID(workspace, filename string) string {
	digest := sha256.Sum256([]byte(workspace + "\x00" + filename))
	return hex.EncodeToString(digest[:])
}

func localTestPayloadBytes(workspace string, source testPayloadSource) ([]byte, error) {
	if source.Bucket != "" || source.Key != "" || source.Region != "" || source.VersionID != "" || source.VersionMode != "" {
		return nil, fmt.Errorf("local payload contains S3 fields")
	}
	switch source.Type {
	case "inline":
		if source.Content == nil || source.FileID != "" {
			return nil, fmt.Errorf("inline source requires content")
		}
		data := []byte(*source.Content)
		switch source.Encoding {
		case "", "text":
			if !utf8.Valid(data) {
				return nil, fmt.Errorf("inline text must use UTF-8")
			}
		case "base64":
			if len(data) > base64.StdEncoding.EncodedLen(maxInlineTestPayloadBytes) {
				return nil, fmt.Errorf("inline payload exceeds 128 KiB")
			}
			decoded, err := base64.StdEncoding.DecodeString(*source.Content)
			if err != nil {
				return nil, fmt.Errorf("invalid base64 payload")
			}
			data = decoded
		default:
			return nil, fmt.Errorf("unsupported inline encoding")
		}
		if len(data) > maxInlineTestPayloadBytes {
			return nil, fmt.Errorf("inline payload exceeds 128 KiB")
		}
		if source.MediaType != "" {
			mediaType, _, err := mime.ParseMediaType(source.MediaType)
			if err != nil || !(strings.HasPrefix(mediaType, "text/") || mediaType == "application/json" || mediaType == "application/octet-stream") {
				return nil, fmt.Errorf("unsupported payload media type")
			}
			if mediaType == "application/json" && !json.Valid(data) {
				return nil, fmt.Errorf("invalid inline JSON")
			}
		}
		if awsCredentialMarker.Match(data) {
			return nil, fmt.Errorf("AWS credential fields or values are not supported in inline payloads")
		}
		return data, nil
	case "upload":
		if source.Content != nil || source.Encoding != "" || source.MediaType != "" || !uploadPayloadIDPattern.MatchString(source.FileID) {
			return nil, fmt.Errorf("uploaded payload requires a workspace file identifier")
		}
		return readPayloadUpload(workspace, source.FileID)
	default:
		return nil, fmt.Errorf("unsupported payload source")
	}
}

func readPayloadUpload(workspace, id string) ([]byte, error) {
	if !workspaceIDPattern.MatchString(workspace) {
		return nil, fmt.Errorf("invalid payload workspace")
	}
	root, err := os.OpenRoot(filepath.Join("data", "uploads", workspace))
	if err != nil {
		return nil, fmt.Errorf("workspace payload file unavailable")
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return nil, fmt.Errorf("workspace payload file unavailable")
	}
	defer dir.Close()
	for {
		entries, err := dir.ReadDir(128)
		if err != nil && err != io.EOF {
			return nil, fmt.Errorf("workspace payload file unavailable")
		}
		for _, entry := range entries {
			if entry.Type().IsRegular() && payloadUploadID(workspace, entry.Name()) == id {
				file, err := root.Open(entry.Name())
				if err != nil {
					return nil, fmt.Errorf("workspace payload file unavailable")
				}
				defer file.Close()
				data, err := io.ReadAll(io.LimitReader(file, maxLocalTestPayloadBytes+1))
				if err != nil {
					return nil, fmt.Errorf("workspace payload file unavailable")
				}
				if len(data) > maxLocalTestPayloadBytes {
					return nil, fmt.Errorf("uploaded payload exceeds 256 KiB; use S3")
				}
				if awsCredentialMarker.Match(data) {
					return nil, fmt.Errorf("AWS credential fields or values are not supported in uploaded payloads")
				}
				return data, nil
			}
		}
		if err == io.EOF {
			return nil, fmt.Errorf("workspace payload file unavailable")
		}
	}
}

func resolveLocalTestPayloads(workspace string, payloads []normalizedTestPayload) (map[string][]byte, error) {
	data := make(map[string][]byte)
	total := 0
	for _, payload := range payloads {
		if payload.Source.Type == "s3" || payload.Source.Type == "legacy-upload" {
			continue
		}
		content, err := localTestPayloadBytes(workspace, payload.Source)
		if err != nil {
			return nil, fmt.Errorf("payload %s: %w", payload.Alias, err)
		}
		total += len(content)
		if total > maxLocalTestPayloadTotal {
			return nil, fmt.Errorf("local payloads exceed 512 KiB total; use S3")
		}
		data[payload.Alias] = content
	}
	return data, nil
}

func localPayloadDigests(data map[string][]byte) map[string]string {
	result := make(map[string]string, len(data))
	for alias, bytes := range data {
		digest := sha256.Sum256(bytes)
		result[alias] = hex.EncodeToString(digest[:])
	}
	return result
}

func localPayloadMount(configMap string, sources []normalizedTestPayload) (corev1.Volume, []corev1.VolumeMount) {
	volume := corev1.Volume{Name: localPayloadVolumeName, VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{
		LocalObjectReference: corev1.LocalObjectReference{Name: configMap},
	}}}
	var mounts []corev1.VolumeMount
	for _, source := range sources {
		if source.Source.Type == "inline" || source.Source.Type == "upload" {
			mounts = append(mounts, corev1.VolumeMount{Name: volume.Name, MountPath: source.MountPath, SubPath: source.Alias, ReadOnly: true})
		}
	}
	return volume, mounts
}
