package server

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"k6-bedrock-dashboard/backend/internal/k8s"
	kubefake "k8s.io/client-go/kubernetes/fake"
)

type s3HeadFunc func(*s3.HeadObjectInput) (*s3.HeadObjectOutput, error)

func (f s3HeadFunc) HeadObject(_ context.Context, request *s3.HeadObjectInput, _ ...func(*s3.Options)) (*s3.HeadObjectOutput, error) {
	return f(request)
}

func TestS3PayloadMetadataPinsVersionAndChecksOwner(t *testing.T) {
	payload := normalizedTestPayload{
		testPayload: testPayload{Alias: "orders.json", Source: testPayloadSource{Bucket: "test-data", Key: "fixtures/orders.json"}},
		MountPath:   "/payloads/orders.json",
	}
	metadata, err := resolveS3Payload(context.Background(), s3HeadFunc(func(input *s3.HeadObjectInput) (*s3.HeadObjectOutput, error) {
		if aws.ToString(input.ExpectedBucketOwner) != "123456789012" || aws.ToString(input.Key) != "fixtures/orders.json" {
			t.Fatalf("unexpected object scope: %#v", input)
		}
		return &s3.HeadObjectOutput{VersionId: aws.String("v2"), ContentLength: aws.Int64(42)}, nil
	}), &payload, "123456789012")
	if err != nil || metadata.Size != 42 || metadata.VersionID != "v2" || payload.Source.VersionMode != "pinned" {
		t.Fatalf("unexpected metadata: %#v, %v", metadata, err)
	}
}

func TestS3PayloadMetadataErrorsAreRedacted(t *testing.T) {
	for _, code := range []string{"NoSuchKey", "AccessDenied"} {
		t.Run(code, func(t *testing.T) {
			_, err := resolveS3Payload(context.Background(), s3HeadFunc(func(*s3.HeadObjectInput) (*s3.HeadObjectOutput, error) {
				return nil, &smithy.GenericAPIError{Code: code, Message: "private response"}
			}), &normalizedTestPayload{}, "123456789012")
			if err == nil || strings.Contains(err.Error(), "private response") || strings.Contains(err.Error(), "not found") != (code == "NoSuchKey") {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestS3PayloadGrantIsScoped(t *testing.T) {
	grants := []s3PayloadGrant{{Workspace: "qa", Cluster: "test", Namespace: "qa", ServiceAccount: "runner", Bucket: "test-data", Region: "eu-west-1", Prefix: "fixtures/", Owner: "123456789012"}}
	source := testPayloadSource{Type: "s3", Bucket: "test-data", Region: "eu-west-1", Key: "fixtures/orders.json"}
	if err := validateS3PayloadSource(source); err != nil {
		t.Fatal(err)
	}
	if _, allowed := s3PayloadOwner(grants, "qa", "test", "qa", "runner", source); !allowed {
		t.Fatal("expected permitted reference")
	}
	if _, allowed := s3PayloadOwner(grants, "other", "test", "qa", "runner", source); allowed {
		t.Fatal("unexpected cross-workspace access")
	}
	if _, allowed := s3PayloadOwner(grants, "qa", "test", "qa", "other", source); allowed {
		t.Fatal("unexpected access with different ServiceAccount")
	}
	source.Key = "fixtures-private/orders.json"
	if _, allowed := s3PayloadOwner(grants, "qa", "test", "qa", "runner", source); allowed {
		t.Fatal("unexpected access to unrelated prefix")
	}
	source.Key = "fixtures/../private.json"
	if err := validateS3PayloadSource(source); err == nil {
		t.Fatal("expected invalid path to be rejected")
	}
}

func TestS3PreflightRejectsUnauthorizedTargetsBeforeCreatingPods(t *testing.T) {
	t.Setenv("STRATOS_S3_PAYLOAD_IMAGE", defaultRunnerImage)
	t.Setenv("STRATOS_RUNNER_GRANTS", `[{"cluster":"allowed","namespace":"qa","serviceAccount":"runner"}]`)
	t.Setenv("STRATOS_S3_PAYLOAD_GRANTS", `[{"workspace":"default","cluster":"allowed","namespace":"qa","serviceAccount":"runner","bucket":"test-data","region":"eu-west-1","prefix":"fixtures/","owner":"123456789012"}]`)
	s, mux := securityServer(t)
	kube := kubefake.NewSimpleClientset()
	s.clientCache["allowed"] = &k8s.EKSClusterClient{Clientset: kube}
	url := "/api/k8s/clusters/allowed/crds/s3-payload-preflight?namespace=qa"
	body := `{"payloadVersion":1,"serviceAccount":"runner","payloads":[{"id":"test","alias":"demo.json","source":{"type":"s3","bucket":"test-data","key":"private/demo.json","region":"eu-west-1"}}]}`
	for _, tc := range []struct {
		name, actor, url string
	}{
		{"cross-prefix", "editor", url},
		{"cross-namespace", "editor", strings.Replace(url, "namespace=qa", "namespace=foreign", 1)},
		{"viewer", "viewer", url},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := securityRequest(mux, http.MethodPost, tc.url, sessionFor(t, s, tc.actor), body)
			if response.Code != http.StatusForbidden {
				t.Fatalf("unexpected preflight response: %d %s", response.Code, response.Body.String())
			}
		})
	}
	if len(kube.Actions()) != 0 {
		t.Fatal("denied preflight contacted Kubernetes")
	}
}
