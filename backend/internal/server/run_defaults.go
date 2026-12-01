package server

import (
	"encoding/json"
	"net/http"
	"strings"
)

const runDefaultsKey = "run_defaults_v2"

type runDefaults struct {
	OutputArgs string `json:"output_args"`
	UseOutput  string `json:"use_output"`
	UseImage   string `json:"use_image"`
	ImageURL   string `json:"image_url"`
}

func sanitizedRunDefaults(raw runDefaults) runDefaults {
	result := runDefaults{UseOutput: "false", UseImage: "false"}
	if checkOutputArguments(raw.OutputArgs) == nil && strings.TrimSpace(raw.OutputArgs) != "" {
		result.OutputArgs = strings.Join(strings.Fields(raw.OutputArgs), " ")
		if raw.UseOutput == "true" {
			result.UseOutput = "true"
		}
	}
	if digestImage.MatchString(raw.ImageURL) {
		result.ImageURL = raw.ImageURL
		if raw.UseImage == "true" {
			result.UseImage = "true"
		}
	}
	return result
}

func (s *Server) savedRunDefaults() runDefaults {
	var value runDefaults
	if s.db != nil {
		raw, err := s.db.GetSetting(runDefaultsKey)
		if err == nil {
			_ = json.Unmarshal([]byte(raw), &value)
		}
	}
	return sanitizedRunDefaults(value)
}

// Migrate the existing settings as a single transaction. Any legacy plaintext
// is kept only in a protected archive for operators to inventory and rotate.
func (s *Server) MigrateRunDefaults() error {
	return s.db.MigrateLegacyRunSettings(func(old map[string]string) ([]byte, string, error) {
		raw, err := json.Marshal(old)
		if err != nil {
			return nil, "", err
		}
		encrypted, err := s.config.Encrypt(raw)
		if err != nil {
			return nil, "", err
		}
		value := sanitizedRunDefaults(runDefaults{
			OutputArgs: old["run_default_output_args"], UseOutput: old["run_default_use_output"],
			ImageURL: old["run_default_image_url"], UseImage: old["run_default_use_image"],
		})
		valueJSON, err := json.Marshal(value)
		return valueJSON, encrypted, err
	})
}

func (s *Server) handleGetRunDefaults(w http.ResponseWriter, r *http.Request) {
	value := s.savedRunDefaults()
	if !isAdmin(r) || (r.Header.Get("X-Auth-Kind") == "token" && !hasScope(r.Header.Get("X-User-Scopes"), "admin:full")) {
		value.OutputArgs = ""
	}
	writeJSON(w, value)
}

func (s *Server) handleSaveRunDefaults(w http.ResponseWriter, r *http.Request) {
	var value runDefaults
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&value) != nil {
		s.writeError(w, 400, "run defaults accept only output and image settings")
		return
	}
	if err := checkOutputArguments(value.OutputArgs); err != nil {
		s.writeError(w, 400, err.Error())
		return
	}
	if value.ImageURL != "" && !digestImage.MatchString(value.ImageURL) {
		s.writeError(w, 400, "default image must be pinned by digest")
		return
	}
	saved, _ := json.Marshal(sanitizedRunDefaults(value))
	if err := s.db.UpsertSetting(runDefaultsKey, string(saved)); err != nil {
		s.writeError(w, 500, "could not save run defaults")
		return
	}
	s.audit("run_defaults.update", r.Header.Get("X-User-Name"), "run_defaults", nil)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) normalizeLaunch(cluster *ClusterConfig, namespace string, workload *workloadRequest) (runnerGrant, error) {
	if workload.UseDefaultOutput && workload.Spec["arguments"] == nil {
		if defaults := s.savedRunDefaults(); defaults.UseOutput == "true" {
			if workload.Spec == nil {
				workload.Spec = make(map[string]any)
			}
			workload.Spec["arguments"] = defaults.OutputArgs
		}
	}
	return normalizeRunnerRequest(cluster, namespace, workload)
}
