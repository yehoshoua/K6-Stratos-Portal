package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
)

const maxS3Payloads = 16

type s3PayloadFailure struct{ code, message string }

func (e *s3PayloadFailure) Error() string { return e.message }

func writeS3PayloadFailure(w http.ResponseWriter, status int, err error) {
	code := "s3_failed"
	var detail *s3PayloadFailure
	switch {
	case errors.As(err, &detail):
		code = detail.code
	case status == http.StatusForbidden:
		code = "s3_denied"
	case status == http.StatusBadRequest:
		code = "s3_invalid"
	case status == http.StatusServiceUnavailable:
		code = "s3_unavailable"
	}
	writeCodedError(w, status, code, err.Error())
}

var (
	s3BucketPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	s3RegionPattern = regexp.MustCompile(`^[a-z]{2}(?:-[a-z]+)+-[0-9]+$`)
	s3OwnerPattern  = regexp.MustCompile(`^[0-9]{12}$`)
)

type s3PayloadGrant struct {
	Workspace      string `json:"workspace"`
	Cluster        string `json:"cluster"`
	Namespace      string `json:"namespace"`
	ServiceAccount string `json:"serviceAccount"`
	Bucket         string `json:"bucket"`
	Region         string `json:"region"`
	Prefix         string `json:"prefix"`
	Owner          string `json:"owner"`
}

func s3PayloadOwner(grants []s3PayloadGrant, workspace, cluster, namespace, serviceAccount string, source testPayloadSource) (string, bool) {
	for _, grant := range grants {
		if grant.Workspace == workspace && grant.Cluster == cluster && grant.Namespace == namespace &&
			grant.ServiceAccount == serviceAccount && grant.Bucket == source.Bucket && grant.Region == source.Region &&
			grant.Prefix != "" && strings.HasSuffix(grant.Prefix, "/") && strings.HasPrefix(source.Key, grant.Prefix) &&
			s3OwnerPattern.MatchString(grant.Owner) {
			return grant.Owner, true
		}
	}
	return "", false
}

func validateS3PayloadSource(source testPayloadSource) error {
	if source.Type != "s3" || source.Content != nil || source.Encoding != "" || source.MediaType != "" || source.FileID != "" {
		return fmt.Errorf("expected only S3 reference fields")
	}
	if !s3BucketPattern.MatchString(source.Bucket) || strings.Contains(source.Bucket, "..") || !s3RegionPattern.MatchString(source.Region) {
		return fmt.Errorf("invalid S3 bucket or region")
	}
	if source.Key == "" || len(source.Key) > 1024 || strings.ContainsAny(source.Key, "?\\") ||
		strings.Contains(strings.ToLower(source.Key), "x-amz-") || strings.IndexFunc(source.Key, unicode.IsControl) >= 0 {
		return fmt.Errorf("invalid S3 object key")
	}
	for _, part := range strings.Split(source.Key, "/") {
		if part == "" || part == "." || part == ".." {
			return fmt.Errorf("invalid S3 object key segment")
		}
	}
	if len(source.VersionID) > 1024 || strings.ContainsAny(source.VersionID, "?&") || strings.IndexFunc(source.VersionID, unicode.IsControl) >= 0 {
		return fmt.Errorf("invalid S3 object version")
	}
	return normalizeS3Version(&source)
}

type s3MetadataClient interface {
	HeadObject(context.Context, *s3.HeadObjectInput, ...func(*s3.Options)) (*s3.HeadObjectOutput, error)
}

type s3PayloadMetadata struct {
	Alias     string `json:"alias"`
	MountPath string `json:"mountPath"`
	Size      int64  `json:"size"`
	MediaType string `json:"mediaType,omitempty"`
	VersionID string `json:"versionId,omitempty"`
	ETag      string `json:"etag,omitempty"`
	Policy    string `json:"versionPolicy"`
}

func resolveS3Payload(ctx context.Context, client s3MetadataClient, payload *normalizedTestPayload, owner string) (s3PayloadMetadata, error) {
	source := &payload.Source
	args := &s3.HeadObjectInput{Bucket: aws.String(source.Bucket), Key: aws.String(source.Key), ExpectedBucketOwner: aws.String(owner)}
	if source.VersionID != "" {
		args.VersionId = aws.String(source.VersionID)
	}
	object, err := client.HeadObject(ctx, args)
	if err != nil {
		var apiError smithy.APIError
		if errors.As(err, &apiError) && (apiError.ErrorCode() == "NotFound" || apiError.ErrorCode() == "NoSuchKey" || apiError.ErrorCode() == "NoSuchVersion") {
			return s3PayloadMetadata{}, &s3PayloadFailure{"s3_missing", "S3 object or version was not found by the backend"}
		}
		return s3PayloadMetadata{}, &s3PayloadFailure{"s3_backend", "the backend AWS role could not read S3 object metadata"}
	}
	if source.VersionMode == "" {
		version := aws.ToString(object.VersionId)
		if version != "" && version != "null" {
			source.VersionID, source.VersionMode = version, "pinned"
		} else {
			source.VersionMode = "latest"
		}
	}
	source.BucketOwner = owner
	return s3PayloadMetadata{
		Alias: payload.Alias, MountPath: payload.MountPath, Size: aws.ToInt64(object.ContentLength),
		MediaType: aws.ToString(object.ContentType), VersionID: source.VersionID, ETag: aws.ToString(object.ETag), Policy: source.VersionMode,
	}, nil
}

func s3PayloadConfig() (string, []s3PayloadGrant) {
	image := strings.TrimSpace(os.Getenv("STRATOS_S3_PAYLOAD_IMAGE"))
	var grants []s3PayloadGrant
	if image == "" || json.Unmarshal([]byte(os.Getenv("STRATOS_S3_PAYLOAD_GRANTS")), &grants) != nil || len(grants) == 0 {
		return "", nil
	}
	return image, grants
}

func (s *Server) handleS3PayloadCapability(w http.ResponseWriter, r *http.Request) {
	image, grants := s3PayloadConfig()
	enabled := false
	for _, grant := range grants {
		if digestImage.MatchString(image) && grant.Workspace == r.Header.Get("X-Workspace-ID") &&
			grant.Cluster == r.PathValue("id") && grant.Namespace == r.URL.Query().Get("namespace") {
			enabled = true
			break
		}
	}
	writeJSON(w, map[string]bool{"enabled": enabled, "local": true})
}

func (s *Server) handleS3PayloadPreflight(w http.ResponseWriter, r *http.Request) {
	namespace := r.URL.Query().Get("namespace")
	cluster, _, err := s.clusterAccess(r, r.PathValue("id"), true)
	if err != nil || namespace == "all" || len(validation.IsDNS1123Label(namespace)) > 0 ||
		s.authorizeCluster(r, r.PathValue("id"), namespace, true) != nil {
		s.writeError(w, http.StatusForbidden, "S3 payload target access denied")
		return
	}
	var request struct {
		Version        int           `json:"payloadVersion"`
		Payloads       []testPayload `json:"payloads"`
		ServiceAccount string        `json:"serviceAccount"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF ||
		len(request.Payloads) == 0 || len(request.Payloads) > maxS3Payloads || len(validation.IsDNS1123Subdomain(request.ServiceAccount)) > 0 {
		s.writeError(w, http.StatusBadRequest, "invalid S3 payload preflight request")
		return
	}
	payloads, err := normalizeTestPayloads(workloadRequest{PayloadVersion: request.Version, Payloads: request.Payloads})
	if err != nil {
		s.writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	client, mock, err := s.getClusterClient(cluster.ID)
	if err != nil || mock || client == nil {
		s.writeError(w, http.StatusBadGateway, "S3 verification requires access to the target Kubernetes cluster")
		return
	}
	_, metadata, status, err := s.prepareS3Payloads(r.Context(), client.Clientset, cluster, namespace, request.ServiceAccount, payloads)
	if err != nil {
		writeS3PayloadFailure(w, status, err)
		return
	}
	writeJSON(w, metadata)
}

func (s *Server) prepareS3Payloads(ctx context.Context, client kubernetes.Interface, cluster *ClusterConfig, namespace, serviceAccount string, payloads []normalizedTestPayload) (string, []s3PayloadMetadata, int, error) {
	image, grants := s3PayloadConfig()
	if !digestImage.MatchString(image) {
		return "", nil, http.StatusServiceUnavailable, fmt.Errorf("S3 payload preflight requires an approved image digest")
	}
	if len(payloads) == 0 || len(payloads) > maxS3Payloads || len(validation.IsDNS1123Subdomain(serviceAccount)) > 0 {
		return "", nil, http.StatusBadRequest, fmt.Errorf("invalid S3 payload preflight request")
	}
	if _, err := runnerPermission(cluster.ID, namespace, serviceAccount); err != nil {
		return "", nil, http.StatusForbidden, err
	}
	owners := make([]string, len(payloads))
	for i, payload := range payloads {
		if err := validateS3PayloadSource(payload.Source); err != nil {
			return "", nil, http.StatusBadRequest, fmt.Errorf("payloads[%d]: %w", i, err)
		}
		owner, allowed := s3PayloadOwner(grants, workspaceID(cluster.WorkspaceID), cluster.ID, namespace, serviceAccount, payload.Source)
		if !allowed {
			return "", nil, http.StatusForbidden, fmt.Errorf("S3 payload source is outside the configured scope")
		}
		owners[i] = owner
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	metadataClient := s.payloadMetadataClient
	if metadataClient == nil {
		cfg, _, err := s.clusterAWSConfig(ctx, cluster)
		if err != nil {
			return "", nil, http.StatusBadGateway, &s3PayloadFailure{"s3_backend", "backend AWS identity is unavailable"}
		}
		metadataClient = func(_ context.Context, _ *ClusterConfig, region string) (s3MetadataClient, error) {
			return s3.NewFromConfig(cfg, func(options *s3.Options) { options.Region = region }), nil
		}
	}
	metadata := make([]s3PayloadMetadata, 0, len(payloads))
	sources := make([]testPayloadSource, 0, len(payloads))
	for i := range payloads {
		objectClient, err := metadataClient(ctx, cluster, payloads[i].Source.Region)
		if err != nil {
			return "", nil, http.StatusBadGateway, &s3PayloadFailure{"s3_backend", "backend AWS identity is unavailable"}
		}
		item, err := resolveS3Payload(ctx, objectClient, &payloads[i], owners[i])
		if err != nil {
			return "", nil, http.StatusBadGateway, err
		}
		if item.Size > maxS3PayloadBytes {
			return "", nil, http.StatusBadRequest, &s3PayloadFailure{"s3_size", "S3 payload exceeds the object size limit"}
		}
		metadata = append(metadata, item)
		sources = append(sources, payloads[i].Source)
	}
	if err := verifyS3PayloadAccess(ctx, client, namespace, serviceAccount, image, sources); err != nil {
		return "", nil, http.StatusBadGateway, err
	}
	return image, metadata, http.StatusOK, nil
}
