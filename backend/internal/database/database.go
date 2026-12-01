package database

import (
	"database/sql"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "github.com/lib/pq"
	_ "github.com/mattn/go-sqlite3"
)

type DB struct {
	conn   *sql.DB
	driver string
}

type ClusterConfig struct {
	ID                  string    `json:"id"`
	Name                string    `json:"name"`
	APIServerURL        string    `json:"api_server_url"`
	AuthType            string    `json:"auth_type"`
	LocalContext        string    `json:"local_context,omitempty"` // Response-only context name; never credentials.
	EncryptedData       string    `json:"-"`
	CACertBase64        string    `json:"ca_cert_base64,omitempty"`
	CreatedAt           time.Time `json:"created_at"`
	KubernetesVersion   string    `json:"kubernetes_version,omitempty"`
	Region              string    `json:"region,omitempty"`
	Namespaces          string    `json:"namespaces,omitempty"`     // Comma-separated list of allowed namespaces
	AWSAccountID        string    `json:"aws_account_id,omitempty"` // AWS Account ID for ECR image resolution
	Environment         string    `json:"environment,omitempty"`    // dev | stage | prod | sandbox — drives Guardian production safety checks
	K6OperatorInstalled bool      `json:"k6_operator_installed"`
	WorkspaceID         string    `json:"workspace_id,omitempty"`
}

type InfluxConfig struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Version   string    `json:"version"` // "v1" or "v2"
	URL       string    `json:"url"`
	Token     string    `json:"token,omitempty"`
	Org       string    `json:"org,omitempty"`
	Bucket    string    `json:"bucket"`
	Username  string    `json:"username,omitempty"`
	Password  string    `json:"password,omitempty"`
	Method    string    `json:"method,omitempty"` // "token" or "basic"
	IsActive  bool      `json:"is_active"`
	CreatedAt time.Time `json:"created_at"`
}

const (
	TemplateTypeCronJob = "cronjob"
	TemplateTypeJob     = "job"
	TemplateTypeTestRun = "testrun"
)

type K6Template struct {
	ID                     string    `json:"id"`
	Name                   string    `json:"name"`
	TemplateType           string    `json:"template_type"`
	Parallelism            int       `json:"parallelism"`
	ScriptName             string    `json:"script_name"`
	ScriptFile             string    `json:"script_file"`
	RunnerImage            string    `json:"runner_image"`
	CPULimit               string    `json:"cpu_limit"`
	MemLimit               string    `json:"mem_limit"`
	ScriptContent          string    `json:"script_content"`
	CreatedAt              time.Time `json:"created_at"`
	SLAThresholds          string    `json:"sla_thresholds,omitempty"`
	ScheduleEnabled        bool      `json:"schedule_enabled"`
	ScheduleCronExpression string    `json:"schedule_cron_expression"`
	ScheduleActive         bool      `json:"schedule_active"`
	ScheduleClusterID      string    `json:"schedule_cluster_id"`
	ScheduleNamespace      string    `json:"schedule_namespace"`
	WorkspaceID            string    `json:"workspace_id,omitempty"`
}

type TestSchedule struct {
	ID             int       `json:"id"`
	Name           string    `json:"name"`
	ClusterID      string    `json:"cluster_id"`
	Namespace      string    `json:"namespace"`
	TemplateID     string    `json:"template_id"`
	CronExpression string    `json:"cron_expression"`
	Active         bool      `json:"active"`
	CreatedAt      time.Time `json:"created_at"`
}

type TestAlert struct {
	ID        int       `json:"id"`
	TestRunID string    `json:"test_run_id"`
	Metric    string    `json:"metric"`
	Threshold string    `json:"threshold"`
	Value     float64   `json:"value"`
	Timestamp time.Time `json:"timestamp"`
}

type User struct {
	Username     string    `json:"username"`
	PasswordHash string    `json:"-"`
	Salt         string    `json:"-"`
	Role         string    `json:"role"`
	CreatedAt    time.Time `json:"created_at"`
}

type SSOConfig struct {
	Name         string `json:"name"`
	Enabled      bool   `json:"enabled"`
	IssuerURL    string `json:"issuer_url"`
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret,omitempty"`
	RedirectURI  string `json:"redirect_uri"`
	AdminGroups  string `json:"admin_groups"`
	EditorGroups string `json:"editor_groups"`
}

func InitDB(driverName, dsn string) (*DB, error) {
	if driverName == "" {
		driverName = "sqlite3"
	}

	if driverName == "sqlite3" || driverName == "sqlite" {
		driverName = "sqlite3"
		dir := filepath.Dir(dsn)
		if err := os.MkdirAll(dir, 0755); err != nil {
			return nil, fmt.Errorf("failed to create db directory: %w", err)
		}
	}

	conn, err := sql.Open(driverName, dsn)
	if err != nil {
		return nil, fmt.Errorf("failed to open database: %w", err)
	}

	db := &DB{conn: conn, driver: driverName}
	db.configurePool()

	if err := db.createTables(); err != nil {
		conn.Close()
		return nil, err
	}

	if err := db.createGuardianTables(); err != nil {
		conn.Close()
		return nil, err
	}

	if err := db.createExecutionTables(); err != nil {
		conn.Close()
		return nil, err
	}

	return db, nil
}

// configurePool tunes connection pool limits per the HA guidance in
// .cursor/rules/backend-ha-leader-election.mdc: Postgres gets a real pool
// for multi-replica deployments, SQLite is capped to a single writer
// connection since the driver serializes writes and a wider pool just
// produces "database is locked" errors under load.
func (db *DB) configurePool() {
	if db.driver == "postgres" {
		db.conn.SetMaxOpenConns(25)
		db.conn.SetMaxIdleConns(10)
		db.conn.SetConnMaxLifetime(30 * time.Minute)
		db.conn.SetConnMaxIdleTime(5 * time.Minute)
		return
	}
	db.conn.SetMaxOpenConns(1)
	db.conn.SetMaxIdleConns(1)
	db.conn.SetConnMaxLifetime(0)
}

func (db *DB) rebind(query string) string {
	if db.driver != "postgres" {
		return query
	}
	var sb strings.Builder
	paramIndex := 1
	for _, r := range query {
		if r == '?' {
			sb.WriteString(fmt.Sprintf("$%d", paramIndex))
			paramIndex++
		} else {
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

func (db *DB) Close() error {
	return db.conn.Close()
}

// Ping is used by the /readyz health probe to confirm the DB connection
// is actually usable, not just that the process is alive.
func (db *DB) Ping() error {
	return db.conn.Ping()
}

func (db *DB) createTables() error {
	clusterTable := `
	CREATE TABLE IF NOT EXISTS clusters (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		api_server_url TEXT NOT NULL,
		auth_type TEXT NOT NULL,
		encrypted_data TEXT,
		ca_cert_base64 TEXT,
		created_at TIMESTAMP NOT NULL,
		kubernetes_version TEXT,
		region TEXT,
		namespaces TEXT
	);`

	settingsTable := `
	CREATE TABLE IF NOT EXISTS settings (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);`

	influxTable := `
	CREATE TABLE IF NOT EXISTS influx_configs (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		version TEXT NOT NULL,
		url TEXT NOT NULL,
		token TEXT,
		org TEXT,
		bucket TEXT NOT NULL,
		username TEXT,
		password TEXT,
		method TEXT,
		is_active INTEGER DEFAULT 0,
		created_at TIMESTAMP NOT NULL
	);`

	templatesTable := `
	CREATE TABLE IF NOT EXISTS k6_templates (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		template_type TEXT NOT NULL DEFAULT 'testrun',
		parallelism INTEGER NOT NULL,
		script_name TEXT NOT NULL,
		script_file TEXT NOT NULL,
		runner_image TEXT,
		cpu_limit TEXT NOT NULL,
		mem_limit TEXT NOT NULL,
		script_content TEXT NOT NULL,
		created_at TIMESTAMP NOT NULL,
		sla_thresholds TEXT,
		schedule_enabled INTEGER NOT NULL DEFAULT 0,
		schedule_cron_expression TEXT NOT NULL DEFAULT '',
		schedule_active INTEGER NOT NULL DEFAULT 1,
		schedule_cluster_id TEXT NOT NULL DEFAULT '',
		schedule_namespace TEXT NOT NULL DEFAULT ''
	);`

	usersTable := `
	CREATE TABLE IF NOT EXISTS users (
		username TEXT PRIMARY KEY,
		password_hash TEXT NOT NULL,
		salt TEXT NOT NULL,
		role TEXT NOT NULL,
		created_at TIMESTAMP NOT NULL
	);`

	ssoConfigTable := `
	CREATE TABLE IF NOT EXISTS sso_config (
		key TEXT PRIMARY KEY,
		enabled INTEGER DEFAULT 0,
		name TEXT DEFAULT '',
		issuer_url TEXT NOT NULL,
		client_id TEXT NOT NULL,
		client_secret TEXT NOT NULL,
		redirect_uri TEXT NOT NULL,
		admin_groups TEXT DEFAULT '',
		editor_groups TEXT DEFAULT ''
	);`

	apiTokensTable := `
	CREATE TABLE IF NOT EXISTS api_tokens (
		token_hash TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		role TEXT NOT NULL,
		scopes TEXT DEFAULT '',
		owned_by TEXT DEFAULT '',
		created_at TIMESTAMP NOT NULL,
		expires_at TIMESTAMP
	);`

	if _, err := db.conn.Exec(clusterTable); err != nil {
		return fmt.Errorf("failed to create clusters table: %w", err)
	}

	if _, err := db.conn.Exec(settingsTable); err != nil {
		return fmt.Errorf("failed to create settings table: %w", err)
	}

	if _, err := db.conn.Exec(influxTable); err != nil {
		return fmt.Errorf("failed to create influx_configs table: %w", err)
	}

	if _, err := db.conn.Exec(templatesTable); err != nil {
		return fmt.Errorf("failed to create k6_templates table: %w", err)
	}
	db.ensureTypedTemplateColumns()

	if _, err := db.conn.Exec(usersTable); err != nil {
		return fmt.Errorf("failed to create users table: %w", err)
	}

	if _, err := db.conn.Exec(ssoConfigTable); err != nil {
		return fmt.Errorf("failed to create sso_config table: %w", err)
	}

	if _, err := db.conn.Exec(apiTokensTable); err != nil {
		return fmt.Errorf("failed to create api_tokens table: %w", err)
	}

	var testSchedulesTable string
	var testAlertsTable string
	if db.driver == "postgres" {
		testSchedulesTable = `
		CREATE TABLE IF NOT EXISTS test_schedules (
			id SERIAL PRIMARY KEY,
			name TEXT NOT NULL,
			cluster_id TEXT NOT NULL,
			namespace TEXT NOT NULL,
			template_id TEXT NOT NULL,
			cron_expression TEXT NOT NULL,
			active INTEGER DEFAULT 1,
			created_at TIMESTAMP NOT NULL
		);`
		testAlertsTable = `
		CREATE TABLE IF NOT EXISTS test_alerts (
			id SERIAL PRIMARY KEY,
			test_run_id TEXT NOT NULL,
			metric TEXT NOT NULL,
			threshold TEXT NOT NULL,
			value DOUBLE PRECISION NOT NULL,
			timestamp TIMESTAMP NOT NULL
		);`
	} else {
		testSchedulesTable = `
		CREATE TABLE IF NOT EXISTS test_schedules (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			cluster_id TEXT NOT NULL,
			namespace TEXT NOT NULL,
			template_id TEXT NOT NULL,
			cron_expression TEXT NOT NULL,
			active INTEGER DEFAULT 1,
			created_at TIMESTAMP NOT NULL
		);`
		testAlertsTable = `
		CREATE TABLE IF NOT EXISTS test_alerts (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			test_run_id TEXT NOT NULL,
			metric TEXT NOT NULL,
			threshold TEXT NOT NULL,
			value REAL NOT NULL,
			timestamp TIMESTAMP NOT NULL
		);`
	}

	if _, err := db.conn.Exec(testSchedulesTable); err != nil {
		return fmt.Errorf("failed to create test_schedules table: %w", err)
	}
	if _, err := db.conn.Exec(testAlertsTable); err != nil {
		return fmt.Errorf("failed to create test_alerts table: %w", err)
	}

	if err := db.ensureWorkspaceTablesAndColumns(); err != nil {
		return fmt.Errorf("failed to initialize workspaces: %w", err)
	}
	if err := db.ensureWorkspaceAccessTables(); err != nil {
		return fmt.Errorf("failed to initialize workspace access: %w", err)
	}

	// Migration: Add namespaces column to clusters table if it does not exist
	var hasNamespaces bool
	if db.driver == "postgres" {
		query := `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clusters' AND column_name='namespaces');`
		_ = db.conn.QueryRow(query).Scan(&hasNamespaces)
	} else {
		rows, err := db.conn.Query("PRAGMA table_info(clusters);")
		if err == nil {
			for rows.Next() {
				var cid int
				var name, ctype string
				var notnull, pk int
				var dfltVal sql.NullString
				if err := rows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil {
					if name == "namespaces" {
						hasNamespaces = true
					}
				}
			}
			rows.Close()
		}
	}
	if !hasNamespaces {
		if _, err := db.conn.Exec("ALTER TABLE clusters ADD COLUMN namespaces TEXT;"); err != nil {
			log.Printf("Warning: failed to migrate namespaces column on clusters: %v", err)
		}
	}

	// Migration: Add aws_account_id column to clusters table if it does not exist
	var hasAWSAccountID bool
	if db.driver == "postgres" {
		_ = db.conn.QueryRow("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clusters' AND column_name='aws_account_id');").Scan(&hasAWSAccountID)
	} else {
		awsRows, err := db.conn.Query("PRAGMA table_info(clusters);")
		if err == nil {
			for awsRows.Next() {
				var cid int
				var name, ctype string
				var notnull, pk int
				var dfltVal sql.NullString
				if err := awsRows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil {
					if name == "aws_account_id" {
						hasAWSAccountID = true
					}
				}
			}
			awsRows.Close()
		}
	}
	if !hasAWSAccountID {
		if _, err := db.conn.Exec("ALTER TABLE clusters ADD COLUMN aws_account_id TEXT DEFAULT '';"); err != nil {
			log.Printf("Warning: failed to migrate aws_account_id column on clusters: %v", err)
		}
	}

	db.ensureColumn("clusters", "environment", "TEXT DEFAULT ''")

	db.ensureSlaThresholdsColumn()

	db.ensureRunnerImageColumn()

	// Migration: Add name, admin_groups, and editor_groups columns to sso_config table if they do not exist
	var hasSsoName, hasAdminGroups, hasEditorGroups bool
	if db.driver == "postgres" {
		_ = db.conn.QueryRow("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sso_config' AND column_name='name');").Scan(&hasSsoName)
		_ = db.conn.QueryRow("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sso_config' AND column_name='admin_groups');").Scan(&hasAdminGroups)
		_ = db.conn.QueryRow("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sso_config' AND column_name='editor_groups');").Scan(&hasEditorGroups)
	} else {
		ssoRows, err := db.conn.Query("PRAGMA table_info(sso_config);")
		if err == nil {
			for ssoRows.Next() {
				var cid int
				var name, ctype string
				var notnull, pk int
				var dfltVal sql.NullString
				if err := ssoRows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil {
					if name == "name" {
						hasSsoName = true
					}
					if name == "admin_groups" {
						hasAdminGroups = true
					}
					if name == "editor_groups" {
						hasEditorGroups = true
					}
				}
			}
			ssoRows.Close()
		}
	}
	if !hasSsoName {
		if _, err := db.conn.Exec("ALTER TABLE sso_config ADD COLUMN name TEXT DEFAULT '';"); err != nil {
			log.Printf("Warning: failed to migrate name column on sso_config: %v", err)
		}
	}
	if !hasAdminGroups {
		if _, err := db.conn.Exec("ALTER TABLE sso_config ADD COLUMN admin_groups TEXT DEFAULT '';"); err != nil {
			log.Printf("Warning: failed to migrate admin_groups column on sso_config: %v", err)
		}
	}
	if !hasEditorGroups {
		if _, err := db.conn.Exec("ALTER TABLE sso_config ADD COLUMN editor_groups TEXT DEFAULT '';"); err != nil {
			log.Printf("Warning: failed to migrate editor_groups column on sso_config: %v", err)
		}
	}

	// Migration: Add scopes column to api_tokens table if it does not exist
	var hasScopes bool
	if db.driver == "postgres" {
		_ = db.conn.QueryRow("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='api_tokens' AND column_name='scopes');").Scan(&hasScopes)
	} else {
		tokRows, err := db.conn.Query("PRAGMA table_info(api_tokens);")
		if err == nil {
			for tokRows.Next() {
				var cid int
				var name, ctype string
				var notnull, pk int
				var dfltVal sql.NullString
				if err := tokRows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil {
					if name == "scopes" {
						hasScopes = true
					}
				}
			}
			tokRows.Close()
		}
	}
	if !hasScopes {
		if _, err := db.conn.Exec("ALTER TABLE api_tokens ADD COLUMN scopes TEXT DEFAULT '';"); err != nil {
			log.Printf("Warning: failed to migrate scopes column on api_tokens: %v", err)
		}
	}

	// Migration: Add owned_by column to api_tokens table if it does not exist.
	// Empty string = admin-managed token; non-empty = self-service token owned by that username.
	var hasOwnedBy bool
	if db.driver == "postgres" {
		_ = db.conn.QueryRow("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='api_tokens' AND column_name='owned_by');").Scan(&hasOwnedBy)
	} else {
		ownedByRows, err := db.conn.Query("PRAGMA table_info(api_tokens);")
		if err == nil {
			for ownedByRows.Next() {
				var cid int
				var cname, ctype string
				var notnull, pk int
				var dfltVal sql.NullString
				if err := ownedByRows.Scan(&cid, &cname, &ctype, &notnull, &dfltVal, &pk); err == nil {
					if cname == "owned_by" {
						hasOwnedBy = true
					}
				}
			}
			ownedByRows.Close()
		}
	}
	if !hasOwnedBy {
		if _, err := db.conn.Exec("ALTER TABLE api_tokens ADD COLUMN owned_by TEXT DEFAULT '';"); err != nil {
			log.Printf("Warning: failed to migrate owned_by column on api_tokens: %v", err)
		}
	}

	return nil
}

func (db *DB) SaveCluster(c *ClusterConfig) error {
	if c.WorkspaceID == "" {
		c.WorkspaceID = "default"
	}
	var query string
	if db.driver == "postgres" {
		query = `
		INSERT INTO clusters (id, name, api_server_url, auth_type, encrypted_data, ca_cert_base64, created_at, kubernetes_version, region, namespaces, aws_account_id, environment, workspace_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		ON CONFLICT (id) DO UPDATE SET
			name = EXCLUDED.name,
			api_server_url = EXCLUDED.api_server_url,
			auth_type = EXCLUDED.auth_type,
			encrypted_data = EXCLUDED.encrypted_data,
			ca_cert_base64 = EXCLUDED.ca_cert_base64,
			created_at = EXCLUDED.created_at,
			kubernetes_version = EXCLUDED.kubernetes_version,
			region = EXCLUDED.region,
			namespaces = EXCLUDED.namespaces,
			aws_account_id = EXCLUDED.aws_account_id,
			environment = EXCLUDED.environment,
			workspace_id = EXCLUDED.workspace_id;`
	} else {
		query = `
		INSERT OR REPLACE INTO clusters (id, name, api_server_url, auth_type, encrypted_data, ca_cert_base64, created_at, kubernetes_version, region, namespaces, aws_account_id, environment, workspace_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
	}

	_, err := db.conn.Exec(query, c.ID, c.Name, c.APIServerURL, c.AuthType, c.EncryptedData, c.CACertBase64, c.CreatedAt, c.KubernetesVersion, c.Region, c.Namespaces, c.AWSAccountID, c.Environment, c.WorkspaceID)
	return err
}

func (db *DB) GetClusters() ([]*ClusterConfig, error) {
	query := db.rebind(`SELECT id, name, api_server_url, auth_type, encrypted_data, ca_cert_base64, created_at, kubernetes_version, region, namespaces, COALESCE(aws_account_id,''), COALESCE(environment,''), COALESCE(workspace_id,'') FROM clusters;`)
	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*ClusterConfig, 0)
	for rows.Next() {
		var c ClusterConfig
		err := rows.Scan(&c.ID, &c.Name, &c.APIServerURL, &c.AuthType, &c.EncryptedData, &c.CACertBase64, &c.CreatedAt, &c.KubernetesVersion, &c.Region, &c.Namespaces, &c.AWSAccountID, &c.Environment, &c.WorkspaceID)
		if err != nil {
			return nil, err
		}
		list = append(list, &c)
	}
	return list, nil
}

func (db *DB) GetClustersByWorkspace(workspaceID string) ([]*ClusterConfig, error) {
	query := db.rebind(`SELECT id, name, api_server_url, auth_type, encrypted_data, ca_cert_base64, created_at, kubernetes_version, region, namespaces, COALESCE(aws_account_id,''), COALESCE(environment,''), COALESCE(workspace_id,'') FROM clusters WHERE workspace_id = ?;`)
	rows, err := db.conn.Query(query, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*ClusterConfig, 0)
	for rows.Next() {
		var c ClusterConfig
		err := rows.Scan(&c.ID, &c.Name, &c.APIServerURL, &c.AuthType, &c.EncryptedData, &c.CACertBase64, &c.CreatedAt, &c.KubernetesVersion, &c.Region, &c.Namespaces, &c.AWSAccountID, &c.Environment, &c.WorkspaceID)
		if err != nil {
			return nil, err
		}
		list = append(list, &c)
	}
	return list, nil
}

func (db *DB) DeleteCluster(id string) error {
	query := db.rebind(`DELETE FROM clusters WHERE id = ?;`)
	_, err := db.conn.Exec(query, id)
	return err
}

func (db *DB) SaveSetting(key, value string) error {
	var query string
	if db.driver == "postgres" {
		query = `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;`
	} else {
		query = `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?);`
	}
	_, err := db.conn.Exec(query, key, value)
	return err
}

func (db *DB) GetSetting(key string) (string, error) {
	query := db.rebind(`SELECT value FROM settings WHERE key = ?;`)
	var value string
	err := db.conn.QueryRow(query, key).Scan(&value)
	if err != nil {
		if err == sql.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	return value, nil
}

func (db *DB) UpsertSetting(key, value string) error {
	var query string
	if db.driver == "postgres" {
		query = `INSERT INTO settings (key, value) VALUES ($1, $2)
			ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;`
	} else {
		query = `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?);`
	}
	_, err := db.conn.Exec(query, key, value)
	return err
}

func (db *DB) SaveInfluxConfig(c *InfluxConfig) error {
	var query string
	isActiveVal := 0
	if c.IsActive {
		isActiveVal = 1
	}
	if db.driver == "postgres" {
		query = `
		INSERT INTO influx_configs (id, name, version, url, token, org, bucket, username, password, method, is_active, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
		ON CONFLICT (id) DO UPDATE SET
			name = EXCLUDED.name,
			version = EXCLUDED.version,
			url = EXCLUDED.url,
			token = EXCLUDED.token,
			org = EXCLUDED.org,
			bucket = EXCLUDED.bucket,
			username = EXCLUDED.username,
			password = EXCLUDED.password,
			method = EXCLUDED.method,
			is_active = EXCLUDED.is_active,
			created_at = EXCLUDED.created_at;`
	} else {
		query = `
		INSERT OR REPLACE INTO influx_configs (id, name, version, url, token, org, bucket, username, password, method, is_active, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
	}
	_, err := db.conn.Exec(query, c.ID, c.Name, c.Version, c.URL, c.Token, c.Org, c.Bucket, c.Username, c.Password, c.Method, isActiveVal, c.CreatedAt)
	return err
}

func (db *DB) GetInfluxConfigs() ([]*InfluxConfig, error) {
	query := db.rebind(`SELECT id, name, version, url, token, org, bucket, username, password, method, is_active, created_at FROM influx_configs ORDER BY created_at DESC;`)
	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*InfluxConfig, 0)
	for rows.Next() {
		var c InfluxConfig
		var isActiveVal int
		err := rows.Scan(&c.ID, &c.Name, &c.Version, &c.URL, &c.Token, &c.Org, &c.Bucket, &c.Username, &c.Password, &c.Method, &isActiveVal, &c.CreatedAt)
		if err != nil {
			return nil, err
		}
		c.IsActive = isActiveVal == 1
		list = append(list, &c)
	}
	return list, nil
}

func (db *DB) DeleteInfluxConfig(id string) error {
	query := db.rebind(`DELETE FROM influx_configs WHERE id = ?;`)
	_, err := db.conn.Exec(query, id)
	return err
}

func (db *DB) SetActiveInfluxConfig(id string) error {
	tx, err := db.conn.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.Exec(db.rebind(`UPDATE influx_configs SET is_active = 0;`)); err != nil {
		return err
	}

	if _, err := tx.Exec(db.rebind(`UPDATE influx_configs SET is_active = 1 WHERE id = ?;`), id); err != nil {
		return err
	}

	return tx.Commit()
}

func (db *DB) GetActiveInfluxConfig() (*InfluxConfig, error) {
	query := db.rebind(`SELECT id, name, version, url, token, org, bucket, username, password, method, is_active, created_at FROM influx_configs WHERE is_active = 1 LIMIT 1;`)
	var c InfluxConfig
	var isActiveVal int
	err := db.conn.QueryRow(query).Scan(&c.ID, &c.Name, &c.Version, &c.URL, &c.Token, &c.Org, &c.Bucket, &c.Username, &c.Password, &c.Method, &isActiveVal, &c.CreatedAt)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	c.IsActive = isActiveVal == 1
	return &c, nil
}

func (db *DB) SaveTemplate(t *K6Template) error {
	db.ensureTypedTemplateColumns()
	if t.TemplateType == "" {
		t.TemplateType = TemplateTypeTestRun
	}
	if t.WorkspaceID == "" {
		t.WorkspaceID = "default"
	}

	var query string
	if db.driver == "postgres" {
		query = `
		INSERT INTO k6_templates (
			id, name, template_type, parallelism, script_name, script_file, runner_image, cpu_limit, mem_limit,
			script_content, created_at, sla_thresholds, schedule_enabled, schedule_cron_expression,
			schedule_active, schedule_cluster_id, schedule_namespace, workspace_id
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
		ON CONFLICT (id) DO UPDATE SET
			name = EXCLUDED.name,
			template_type = EXCLUDED.template_type,
			parallelism = EXCLUDED.parallelism,
			script_name = EXCLUDED.script_name,
			script_file = EXCLUDED.script_file,
			runner_image = EXCLUDED.runner_image,
			cpu_limit = EXCLUDED.cpu_limit,
			mem_limit = EXCLUDED.mem_limit,
			script_content = EXCLUDED.script_content,
			created_at = EXCLUDED.created_at,
			sla_thresholds = EXCLUDED.sla_thresholds,
			schedule_enabled = EXCLUDED.schedule_enabled,
			schedule_cron_expression = EXCLUDED.schedule_cron_expression,
			schedule_active = EXCLUDED.schedule_active,
			schedule_cluster_id = EXCLUDED.schedule_cluster_id,
			schedule_namespace = EXCLUDED.schedule_namespace,
			workspace_id = EXCLUDED.workspace_id;`
	} else {
		query = `
		INSERT OR REPLACE INTO k6_templates (
			id, name, template_type, parallelism, script_name, script_file, runner_image, cpu_limit, mem_limit,
			script_content, created_at, sla_thresholds, schedule_enabled, schedule_cron_expression,
			schedule_active, schedule_cluster_id, schedule_namespace, workspace_id
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
	}

	scheduleEnabled := 0
	if t.ScheduleEnabled {
		scheduleEnabled = 1
	}
	scheduleActive := 0
	if t.ScheduleActive {
		scheduleActive = 1
	}

	_, err := db.conn.Exec(
		query,
		t.ID, t.Name, t.TemplateType, t.Parallelism, t.ScriptName, t.ScriptFile, t.RunnerImage,
		t.CPULimit, t.MemLimit, t.ScriptContent, t.CreatedAt, t.SLAThresholds,
		scheduleEnabled, t.ScheduleCronExpression, scheduleActive, t.ScheduleClusterID, t.ScheduleNamespace, t.WorkspaceID,
	)
	return err
}

func (db *DB) GetTemplates() ([]*K6Template, error) {
	db.ensureTypedTemplateColumns()
	query := db.rebind(`
		SELECT id, name, template_type, parallelism, script_name, script_file, runner_image, cpu_limit, mem_limit,
			script_content, created_at, sla_thresholds, schedule_enabled, schedule_cron_expression,
			schedule_active, schedule_cluster_id, schedule_namespace, COALESCE(workspace_id,'')
		FROM k6_templates ORDER BY created_at DESC;`)

	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*K6Template, 0)
	for rows.Next() {
		t, scanErr := scanK6Template(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		list = append(list, t)
	}
	return list, nil
}

func (db *DB) GetTemplatesByWorkspace(workspaceID string) ([]*K6Template, error) {
	db.ensureTypedTemplateColumns()
	query := db.rebind(`
		SELECT id, name, template_type, parallelism, script_name, script_file, runner_image, cpu_limit, mem_limit,
			script_content, created_at, sla_thresholds, schedule_enabled, schedule_cron_expression,
			schedule_active, schedule_cluster_id, schedule_namespace, COALESCE(workspace_id,'')
		FROM k6_templates WHERE workspace_id = ? ORDER BY created_at DESC;`)

	rows, err := db.conn.Query(query, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*K6Template, 0)
	for rows.Next() {
		t, scanErr := scanK6Template(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		list = append(list, t)
	}
	return list, nil
}

func (db *DB) GetTemplate(id string) (*K6Template, error) {
	db.ensureTypedTemplateColumns()
	query := db.rebind(`
		SELECT id, name, template_type, parallelism, script_name, script_file, runner_image, cpu_limit, mem_limit,
			script_content, created_at, sla_thresholds, schedule_enabled, schedule_cron_expression,
			schedule_active, schedule_cluster_id, schedule_namespace, COALESCE(workspace_id,'')
		FROM k6_templates WHERE id = ? LIMIT 1;`)

	rows, err := db.conn.Query(query, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		return nil, nil
	}
	t, scanErr := scanK6Template(rows)
	if scanErr != nil {
		return nil, scanErr
	}
	return t, nil
}

func (db *DB) GetScheduledTemplates() ([]*K6Template, error) {
	db.ensureTypedTemplateColumns()
	query := db.rebind(`
		SELECT id, name, template_type, parallelism, script_name, script_file, runner_image, cpu_limit, mem_limit,
			script_content, created_at, sla_thresholds, schedule_enabled, schedule_cron_expression,
			schedule_active, schedule_cluster_id, schedule_namespace, COALESCE(workspace_id,'')
		FROM k6_templates
		WHERE schedule_enabled = 1 AND template_type = ?
		ORDER BY created_at DESC;`)

	rows, err := db.conn.Query(query, TemplateTypeTestRun)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*K6Template, 0)
	for rows.Next() {
		t, scanErr := scanK6Template(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		list = append(list, t)
	}
	return list, nil
}

func scanK6Template(scanner interface {
	Scan(dest ...any) error
}) (*K6Template, error) {
	var t K6Template
	var slaNull sql.NullString
	var runnerNull sql.NullString
	var scheduleEnabledVal int
	var scheduleActiveVal int
	if err := scanner.Scan(
		&t.ID, &t.Name, &t.TemplateType, &t.Parallelism, &t.ScriptName, &t.ScriptFile, &runnerNull,
		&t.CPULimit, &t.MemLimit, &t.ScriptContent, &t.CreatedAt, &slaNull,
		&scheduleEnabledVal, &t.ScheduleCronExpression, &scheduleActiveVal, &t.ScheduleClusterID, &t.ScheduleNamespace,
		&t.WorkspaceID,
	); err != nil {
		return nil, err
	}
	if slaNull.Valid {
		t.SLAThresholds = slaNull.String
	}
	if runnerNull.Valid {
		t.RunnerImage = runnerNull.String
	}
	t.ScheduleEnabled = scheduleEnabledVal == 1
	t.ScheduleActive = scheduleActiveVal == 1
	if t.TemplateType == "" {
		t.TemplateType = TemplateTypeTestRun
	}
	return &t, nil
}

func (db *DB) DeleteTemplate(id string) error {
	query := db.rebind(`DELETE FROM k6_templates WHERE id = ?;`)
	_, err := db.conn.Exec(query, id)
	return err
}

func (db *DB) ensureRunnerImageColumn() {
	if db.driver == "postgres" {
		if _, err := db.conn.Exec("ALTER TABLE k6_templates ADD COLUMN IF NOT EXISTS runner_image TEXT;"); err != nil {
			log.Printf("Warning: failed to migrate runner_image column on k6_templates: %v", err)
		}
		return
	}

	var hasRunnerImage bool
	riRows, err := db.conn.Query("PRAGMA table_info(k6_templates);")
	if err == nil {
		for riRows.Next() {
			var cid int
			var name, ctype string
			var notnull, pk int
			var dfltVal sql.NullString
			if err := riRows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil {
				if name == "runner_image" {
					hasRunnerImage = true
				}
			}
		}
		riRows.Close()
	}
	if !hasRunnerImage {
		if _, err := db.conn.Exec("ALTER TABLE k6_templates ADD COLUMN runner_image TEXT;"); err != nil {
			log.Printf("Warning: failed to migrate runner_image column on k6_templates: %v", err)
		}
	}
}

func (db *DB) ensureSlaThresholdsColumn() {
	if db.driver == "postgres" {
		if _, err := db.conn.Exec("ALTER TABLE k6_templates ADD COLUMN IF NOT EXISTS sla_thresholds TEXT;"); err != nil {
			log.Printf("Warning: failed to migrate sla_thresholds column on k6_templates: %v", err)
		}
		return
	}

	var hasSlaThresholds bool
	tRows, err := db.conn.Query("PRAGMA table_info(k6_templates);")
	if err == nil {
		for tRows.Next() {
			var cid int
			var name, ctype string
			var notnull, pk int
			var dfltVal sql.NullString
			if err := tRows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil {
				if name == "sla_thresholds" {
					hasSlaThresholds = true
				}
			}
		}
		tRows.Close()
	}
	if !hasSlaThresholds {
		if _, err := db.conn.Exec("ALTER TABLE k6_templates ADD COLUMN sla_thresholds TEXT;"); err != nil {
			log.Printf("Warning: failed to migrate sla_thresholds column on k6_templates: %v", err)
		}
	}
}

func (db *DB) ensureTypedTemplateColumns() {
	db.ensureRunnerImageColumn()
	db.ensureSlaThresholdsColumn()

	columns := []struct {
		name string
		ddl  string
	}{
		{"template_type", "TEXT NOT NULL DEFAULT 'testrun'"},
		{"schedule_enabled", "INTEGER NOT NULL DEFAULT 0"},
		{"schedule_cron_expression", "TEXT NOT NULL DEFAULT ''"},
		{"schedule_active", "INTEGER NOT NULL DEFAULT 1"},
		{"schedule_cluster_id", "TEXT NOT NULL DEFAULT ''"},
		{"schedule_namespace", "TEXT NOT NULL DEFAULT ''"},
	}

	for _, col := range columns {
		if db.driver == "postgres" {
			stmt := fmt.Sprintf("ALTER TABLE k6_templates ADD COLUMN IF NOT EXISTS %s %s;", col.name, col.ddl)
			if _, err := db.conn.Exec(stmt); err != nil {
				log.Printf("Warning: failed to migrate %s column on k6_templates: %v", col.name, err)
			}
			continue
		}

		hasColumn := false
		rows, err := db.conn.Query("PRAGMA table_info(k6_templates);")
		if err == nil {
			for rows.Next() {
				var cid int
				var name, ctype string
				var notnull, pk int
				var dfltVal sql.NullString
				if err := rows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil && name == col.name {
					hasColumn = true
				}
			}
			rows.Close()
		}
		if !hasColumn {
			stmt := fmt.Sprintf("ALTER TABLE k6_templates ADD COLUMN %s %s;", col.name, col.ddl)
			if _, err := db.conn.Exec(stmt); err != nil {
				log.Printf("Warning: failed to migrate %s column on k6_templates: %v", col.name, err)
			}
		}
	}

	backfill := db.rebind(`UPDATE k6_templates SET template_type = 'testrun' WHERE template_type IS NULL OR template_type = '';`)
	if _, err := db.conn.Exec(backfill); err != nil {
		log.Printf("Warning: failed to backfill template_type on k6_templates: %v", err)
	}
}

func isMissingColumnError(err error, column string) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	col := strings.ToLower(column)
	return (strings.Contains(msg, "no such column") && strings.Contains(msg, col)) ||
		strings.Contains(msg, fmt.Sprintf("column \"%s\" does not exist", col)) ||
		strings.Contains(msg, fmt.Sprintf("has no column named %s", col)) ||
		strings.Contains(msg, fmt.Sprintf("unknown column '%s'", col))
}

func (db *DB) SaveUser(u *User) error { return db.saveUser(u, false) }

// SaveSSOUser atomically refuses to replace a local account or another OIDC
// identity, even if the account changes after the callback's initial lookup.
func (db *DB) SaveSSOUser(u *User) error { return db.saveUser(u, true) }

func (db *DB) saveUser(u *User, ssoOnly bool) error {
	var query string
	if db.driver == "postgres" {
		query = `
		INSERT INTO users (username, password_hash, salt, role, created_at)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (username) DO UPDATE SET
			password_hash = EXCLUDED.password_hash,
			salt = EXCLUDED.salt,
			role = EXCLUDED.role,
			created_at = EXCLUDED.created_at;`
	} else {
		query = `INSERT OR REPLACE INTO users (username, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?);`
	}
	if ssoOnly {
		if !strings.HasPrefix(u.Salt, "oidc:") || u.PasswordHash != "" {
			return fmt.Errorf("invalid OIDC account")
		}
		query = db.rebind(`INSERT INTO users (username,password_hash,salt,role,created_at) VALUES (?,?,?,?,?)
            ON CONFLICT (username) DO UPDATE SET salt=EXCLUDED.salt,role=EXCLUDED.role
            WHERE users.password_hash = '' AND (users.salt=EXCLUDED.salt OR users.salt='sso_user')`)
	}
	tx, err := db.conn.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var oldHash, oldSalt, oldRole string
	err = tx.QueryRow(db.rebind("SELECT password_hash, salt, role FROM users WHERE username = ?"), u.Username).Scan(&oldHash, &oldSalt, &oldRole)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if err == nil && (oldHash != u.PasswordHash || oldSalt != u.Salt || oldRole != u.Role) {
		if _, err := tx.Exec(db.rebind("DELETE FROM api_tokens WHERE owned_by = ?"), u.Username); err != nil {
			return err
		}
	}
	result, err := tx.Exec(query, u.Username, u.PasswordHash, u.Salt, u.Role, u.CreatedAt)
	if err != nil {
		return err
	}
	if ssoOnly {
		affected, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if affected != 1 {
			return fmt.Errorf("OIDC identity conflicts with an existing account")
		}
	}
	return tx.Commit()
}

func (db *DB) DeleteUser(username string) error {
	tx, err := db.conn.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, table := range []string{"api_tokens", "workspace_users", "user_scopes", "users"} {
		key := "username"
		if table == "api_tokens" {
			key = "owned_by"
		}
		if _, err := tx.Exec(db.rebind("DELETE FROM "+table+" WHERE "+key+" = ?"), username); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (db *DB) GetUsers() ([]*User, error) {
	query := db.rebind(`SELECT username, password_hash, salt, role, created_at FROM users ORDER BY created_at DESC;`)
	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*User, 0)
	for rows.Next() {
		var u User
		err := rows.Scan(&u.Username, &u.PasswordHash, &u.Salt, &u.Role, &u.CreatedAt)
		if err != nil {
			return nil, err
		}
		list = append(list, &u)
	}
	return list, nil
}

func (db *DB) GetUser(username string) (*User, error) {
	query := db.rebind(`SELECT username, password_hash, salt, role, created_at FROM users WHERE username = ? LIMIT 1;`)
	var u User
	err := db.conn.QueryRow(query, username).Scan(&u.Username, &u.PasswordHash, &u.Salt, &u.Role, &u.CreatedAt)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &u, nil
}

func (db *DB) SaveSSOConfig(c *SSOConfig) error {
	if c.ClientSecret == "" {
		existing, err := db.GetSSOConfig()
		if err == nil && existing != nil && existing.ClientSecret != "" {
			c.ClientSecret = existing.ClientSecret
		}
	}
	var query string
	enabledVal := 0
	if c.Enabled {
		enabledVal = 1
	}
	if db.driver == "postgres" {
		query = `
		INSERT INTO sso_config (key, enabled, name, issuer_url, client_id, client_secret, redirect_uri, admin_groups, editor_groups)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		ON CONFLICT (key) DO UPDATE SET
			enabled = EXCLUDED.enabled,
			name = EXCLUDED.name,
			issuer_url = EXCLUDED.issuer_url,
			client_id = EXCLUDED.client_id,
			client_secret = EXCLUDED.client_secret,
			redirect_uri = EXCLUDED.redirect_uri,
			admin_groups = EXCLUDED.admin_groups,
			editor_groups = EXCLUDED.editor_groups;`
	} else {
		query = `
		INSERT OR REPLACE INTO sso_config (key, enabled, name, issuer_url, client_id, client_secret, redirect_uri, admin_groups, editor_groups)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
	}
	_, err := db.conn.Exec(query, "main", enabledVal, c.Name, c.IssuerURL, c.ClientID, c.ClientSecret, c.RedirectURI, c.AdminGroups, c.EditorGroups)
	return err
}

func (db *DB) GetSSOConfig() (*SSOConfig, error) {
	query := db.rebind(`SELECT enabled, name, issuer_url, client_id, client_secret, redirect_uri, admin_groups, editor_groups FROM sso_config WHERE key = 'main' LIMIT 1;`)
	var c SSOConfig
	var enabledVal int
	err := db.conn.QueryRow(query).Scan(&enabledVal, &c.Name, &c.IssuerURL, &c.ClientID, &c.ClientSecret, &c.RedirectURI, &c.AdminGroups, &c.EditorGroups)
	if err != nil {
		if err == sql.ErrNoRows {
			return &SSOConfig{Enabled: false}, nil
		}
		return nil, err
	}
	c.Enabled = enabledVal == 1
	return &c, nil
}

type APIToken struct {
	TokenHash string `json:"token_hash"`
	Name      string `json:"name"`
	Role      string `json:"role"`
	Scopes    string `json:"scopes"`
	// OwnedBy binds tokens to their issuer. It is empty only for legacy
	// administrator-managed tokens, which should be reissued.
	OwnedBy   string     `json:"owned_by"`
	CreatedAt time.Time  `json:"created_at"`
	ExpiresAt *time.Time `json:"expires_at"`
}

func (db *DB) SaveAPIToken(tokenHash string, name string, role string, scopes string, ownedBy string, expiresAt *time.Time) error {
	query := db.rebind(`INSERT INTO api_tokens (token_hash, name, role, scopes, owned_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?);`)
	_, err := db.conn.Exec(query, tokenHash, name, role, scopes, ownedBy, time.Now(), expiresAt)
	return err
}

func (db *DB) ListAPITokens() ([]*APIToken, error) {
	query := db.rebind(`SELECT token_hash, name, role, scopes, COALESCE(owned_by,''), created_at, expires_at FROM api_tokens ORDER BY created_at DESC;`)
	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var tokens []*APIToken
	for rows.Next() {
		var t APIToken
		err := rows.Scan(&t.TokenHash, &t.Name, &t.Role, &t.Scopes, &t.OwnedBy, &t.CreatedAt, &t.ExpiresAt)
		if err != nil {
			return nil, err
		}
		tokens = append(tokens, &t)
	}
	return tokens, nil
}

// ListAPITokensByOwner returns only tokens created by the given user via
// the self-service endpoint (owned_by = username). Admin-managed tokens
// (owned_by empty) are excluded.
func (db *DB) ListAPITokensByOwner(username string) ([]*APIToken, error) {
	query := db.rebind(`SELECT token_hash, name, role, scopes, COALESCE(owned_by,''), created_at, expires_at FROM api_tokens WHERE owned_by = ? ORDER BY created_at DESC;`)
	rows, err := db.conn.Query(query, username)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var tokens []*APIToken
	for rows.Next() {
		var t APIToken
		err := rows.Scan(&t.TokenHash, &t.Name, &t.Role, &t.Scopes, &t.OwnedBy, &t.CreatedAt, &t.ExpiresAt)
		if err != nil {
			return nil, err
		}
		tokens = append(tokens, &t)
	}
	return tokens, nil
}

func (db *DB) DeleteAPIToken(tokenHash string) error {
	query := db.rebind(`DELETE FROM api_tokens WHERE token_hash = ?;`)
	_, err := db.conn.Exec(query, tokenHash)
	return err
}

// DeleteAPITokenByHashAndOwner deletes a token only if it belongs to the
// specified owner. Returns (false, nil) if the token exists but belongs to
// someone else (caller should return 403), (false, err) on DB error.
func (db *DB) DeleteAPITokenByHashAndOwner(tokenHash, owner string) (deleted bool, err error) {
	query := db.rebind(`DELETE FROM api_tokens WHERE token_hash = ? AND owned_by = ?;`)
	res, err := db.conn.Exec(query, tokenHash, owner)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func (db *DB) GetAPITokenByHash(tokenHash string) (*APIToken, error) {
	query := db.rebind(`SELECT token_hash, name, role, scopes, COALESCE(owned_by,''), created_at, expires_at FROM api_tokens WHERE token_hash = ? LIMIT 1;`)
	var t APIToken
	err := db.conn.QueryRow(query, tokenHash).Scan(&t.TokenHash, &t.Name, &t.Role, &t.Scopes, &t.OwnedBy, &t.CreatedAt, &t.ExpiresAt)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &t, nil
}

// --- Test Schedules Helpers ---

func (db *DB) SaveSchedule(s *TestSchedule) error {
	var query string
	if db.driver == "postgres" {
		if s.ID > 0 {
			query = `UPDATE test_schedules SET name=$1, cluster_id=$2, namespace=$3, template_id=$4, cron_expression=$5, active=$6 WHERE id=$7`
			_, err := db.conn.Exec(query, s.Name, s.ClusterID, s.Namespace, s.TemplateID, s.CronExpression, s.Active, s.ID)
			return err
		}
		query = `INSERT INTO test_schedules (name, cluster_id, namespace, template_id, cron_expression, active, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`
		return db.conn.QueryRow(query, s.Name, s.ClusterID, s.Namespace, s.TemplateID, s.CronExpression, s.Active, s.CreatedAt).Scan(&s.ID)
	} else {
		if s.ID > 0 {
			query = `UPDATE test_schedules SET name=?, cluster_id=?, namespace=?, template_id=?, cron_expression=?, active=? WHERE id=?`
			_, err := db.conn.Exec(query, s.Name, s.ClusterID, s.Namespace, s.TemplateID, s.CronExpression, s.Active, s.ID)
			return err
		}
		query = `INSERT INTO test_schedules (name, cluster_id, namespace, template_id, cron_expression, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
		res, err := db.conn.Exec(query, s.Name, s.ClusterID, s.Namespace, s.TemplateID, s.CronExpression, s.Active, s.CreatedAt)
		if err != nil {
			return err
		}
		id, err := res.LastInsertId()
		if err == nil {
			s.ID = int(id)
		}
		return nil
	}
}

func (db *DB) GetSchedule(id int) (*TestSchedule, error) {
	query := db.rebind(`SELECT id, name, cluster_id, namespace, template_id, cron_expression, active, created_at FROM test_schedules WHERE id = ?`)
	row := db.conn.QueryRow(query, id)
	var s TestSchedule
	var activeVal int
	err := row.Scan(&s.ID, &s.Name, &s.ClusterID, &s.Namespace, &s.TemplateID, &s.CronExpression, &activeVal, &s.CreatedAt)
	if err != nil {
		return nil, err
	}
	s.Active = activeVal == 1
	return &s, nil
}

func (db *DB) GetSchedules() ([]*TestSchedule, error) {
	query := db.rebind(`SELECT id, name, cluster_id, namespace, template_id, cron_expression, active, created_at FROM test_schedules ORDER BY created_at DESC`)
	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*TestSchedule, 0)
	for rows.Next() {
		var s TestSchedule
		var activeVal int
		err := rows.Scan(&s.ID, &s.Name, &s.ClusterID, &s.Namespace, &s.TemplateID, &s.CronExpression, &activeVal, &s.CreatedAt)
		if err != nil {
			return nil, err
		}
		s.Active = activeVal == 1
		list = append(list, &s)
	}
	return list, nil
}

func (db *DB) DeleteSchedule(id int) error {
	query := db.rebind(`DELETE FROM test_schedules WHERE id = ?`)
	_, err := db.conn.Exec(query, id)
	return err
}

// --- Test Alerts Helpers ---

func (db *DB) SaveAlert(a *TestAlert) error {
	var query string
	if db.driver == "postgres" {
		query = `INSERT INTO test_alerts (test_run_id, metric, threshold, value, timestamp) VALUES ($1, $2, $3, $4, $5) RETURNING id`
		return db.conn.QueryRow(query, a.TestRunID, a.Metric, a.Threshold, a.Value, a.Timestamp).Scan(&a.ID)
	} else {
		query = `INSERT INTO test_alerts (test_run_id, metric, threshold, value, timestamp) VALUES (?, ?, ?, ?, ?)`
		res, err := db.conn.Exec(query, a.TestRunID, a.Metric, a.Threshold, a.Value, a.Timestamp)
		if err != nil {
			return err
		}
		id, err := res.LastInsertId()
		if err == nil {
			a.ID = int(id)
		}
		return nil
	}
}

func (db *DB) GetAlerts() ([]*TestAlert, error) {
	query := db.rebind(`SELECT id, test_run_id, metric, threshold, value, timestamp FROM test_alerts ORDER BY timestamp DESC LIMIT 100`)
	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]*TestAlert, 0)
	for rows.Next() {
		var a TestAlert
		err := rows.Scan(&a.ID, &a.TestRunID, &a.Metric, &a.Threshold, &a.Value, &a.Timestamp)
		if err != nil {
			return nil, err
		}
		list = append(list, &a)
	}
	return list, nil
}

func (db *DB) ensureWorkspaceIdColumn(tableName string) {
	if db.driver == "postgres" {
		stmt := fmt.Sprintf("ALTER TABLE %s ADD COLUMN IF NOT EXISTS workspace_id TEXT DEFAULT '';", tableName)
		if _, err := db.conn.Exec(stmt); err != nil {
			log.Printf("Warning: failed to migrate workspace_id column on %s: %v", tableName, err)
		}
		return
	}

	var hasWorkspaceId bool
	rows, err := db.conn.Query(fmt.Sprintf("PRAGMA table_info(%s);", tableName))
	if err == nil {
		for rows.Next() {
			var cid int
			var name, ctype string
			var notnull, pk int
			var dfltVal sql.NullString
			if err := rows.Scan(&cid, &name, &ctype, &notnull, &dfltVal, &pk); err == nil && name == "workspace_id" {
				hasWorkspaceId = true
			}
		}
		rows.Close()
	}
	if !hasWorkspaceId {
		stmt := fmt.Sprintf("ALTER TABLE %s ADD COLUMN workspace_id TEXT DEFAULT '';", tableName)
		if _, err := db.conn.Exec(stmt); err != nil {
			log.Printf("Warning: failed to migrate workspace_id column on %s: %v", tableName, err)
		}
	}
}

func (db *DB) ensureWorkspaceTablesAndColumns() error {
	workspacesTable := `
	CREATE TABLE IF NOT EXISTS workspaces (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		created_at TIMESTAMP NOT NULL
	);`
	workspaceUsersTable := `
	CREATE TABLE IF NOT EXISTS workspace_users (
		workspace_id TEXT NOT NULL,
		username TEXT NOT NULL,
		role TEXT NOT NULL,
		PRIMARY KEY (workspace_id, username)
	);`

	if _, err := db.conn.Exec(workspacesTable); err != nil {
		return fmt.Errorf("failed to create workspaces table: %w", err)
	}
	if _, err := db.conn.Exec(workspaceUsersTable); err != nil {
		return fmt.Errorf("failed to create workspace_users table: %w", err)
	}

	db.ensureWorkspaceIdColumn("clusters")
	db.ensureWorkspaceIdColumn("k6_templates")

	var count int
	countQuery := db.rebind("SELECT COUNT(*) FROM workspaces")
	if err := db.conn.QueryRow(countQuery).Scan(&count); err == nil && count == 0 {
		insertWS := db.rebind("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)")
		_, _ = db.conn.Exec(insertWS, "default", "Default Workspace", time.Now())

		updClusters := db.rebind("UPDATE clusters SET workspace_id = 'default' WHERE workspace_id IS NULL OR workspace_id = ''")
		_, _ = db.conn.Exec(updClusters)

		updTemplates := db.rebind("UPDATE k6_templates SET workspace_id = 'default' WHERE workspace_id IS NULL OR workspace_id = ''")
		_, _ = db.conn.Exec(updTemplates)

		insertMember := db.rebind("INSERT INTO workspace_users (workspace_id, username, role) VALUES (?, ?, ?)")
		_, _ = db.conn.Exec(insertMember, "default", "admin", "administrator")
	}

	return nil
}

type Workspace struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"created_at"`
}

type WorkspaceUser struct {
	WorkspaceID string `json:"workspace_id"`
	Username    string `json:"username"`
	Role        string `json:"role"`
	Source      string `json:"source,omitempty"`
}

func (db *DB) GetWorkspaces() ([]*Workspace, error) {
	query := db.rebind("SELECT id, name, created_at FROM workspaces ORDER BY created_at DESC")
	rows, err := db.conn.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []*Workspace
	for rows.Next() {
		var w Workspace
		if err := rows.Scan(&w.ID, &w.Name, &w.CreatedAt); err != nil {
			return nil, err
		}
		list = append(list, &w)
	}
	return list, nil
}

func (db *DB) GetWorkspacesForUser(username string) ([]*Workspace, error) {
	query := db.rebind(`
		SELECT w.id, w.name, w.created_at
		FROM workspaces w
		JOIN workspace_users wu ON w.id = wu.workspace_id
		WHERE wu.username = ?
		ORDER BY w.created_at DESC`)
	rows, err := db.conn.Query(query, username)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []*Workspace
	for rows.Next() {
		var w Workspace
		if err := rows.Scan(&w.ID, &w.Name, &w.CreatedAt); err != nil {
			return nil, err
		}
		list = append(list, &w)
	}
	return list, nil
}

func (db *DB) GetWorkspaceUserRole(workspaceID, username string) (string, error) {
	query := db.rebind("SELECT role FROM workspace_users WHERE workspace_id = ? AND username = ? LIMIT 1")
	var role string
	err := db.conn.QueryRow(query, workspaceID, username).Scan(&role)
	if err != nil {
		if err == sql.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	return role, nil
}

func (db *DB) SaveWorkspace(w *Workspace) error {
	var query string
	if db.driver == "postgres" {
		query = `
		INSERT INTO workspaces (id, name, created_at) VALUES ($1, $2, $3)
		ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;`
	} else {
		query = "INSERT OR REPLACE INTO workspaces (id, name, created_at) VALUES (?, ?, ?);"
	}
	_, err := db.conn.Exec(query, w.ID, w.Name, w.CreatedAt)
	return err
}

func (db *DB) SaveWorkspaceUser(wu *WorkspaceUser) error {
	return db.SaveWorkspaceUserWithSource(wu, "manual")
}

func (db *DB) GetWorkspaceUsers(workspaceID string) ([]*WorkspaceUser, error) {
	query := db.rebind("SELECT workspace_id, username, role, COALESCE(source, 'manual') FROM workspace_users WHERE workspace_id = ?")
	rows, err := db.conn.Query(query, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []*WorkspaceUser
	for rows.Next() {
		var wu WorkspaceUser
		if err := rows.Scan(&wu.WorkspaceID, &wu.Username, &wu.Role, &wu.Source); err != nil {
			return nil, err
		}
		list = append(list, &wu)
	}
	return list, nil
}

func (db *DB) DeleteWorkspace(id string) error {
	tx, err := db.conn.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	delMembers := db.rebind("DELETE FROM workspace_users WHERE workspace_id = ?")
	if _, err := tx.Exec(delMembers, id); err != nil {
		return err
	}

	delMappings := db.rebind("DELETE FROM workspace_group_mappings WHERE workspace_id = ?")
	if _, err := tx.Exec(delMappings, id); err != nil {
		return err
	}

	delClusters := db.rebind("DELETE FROM clusters WHERE workspace_id = ?")
	if _, err := tx.Exec(delClusters, id); err != nil {
		return err
	}

	delTemplates := db.rebind("DELETE FROM k6_templates WHERE workspace_id = ?")
	if _, err := tx.Exec(delTemplates, id); err != nil {
		return err
	}

	delWS := db.rebind("DELETE FROM workspaces WHERE id = ?")
	if _, err := tx.Exec(delWS, id); err != nil {
		return err
	}

	return tx.Commit()
}

func (db *DB) GetUserBySSOIdentity(identity string) (*User, error) {
	var username string
	err := db.conn.QueryRow(db.rebind("SELECT username FROM users WHERE salt = ? LIMIT 1"), identity).Scan(&username)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return db.GetUser(username)
}
