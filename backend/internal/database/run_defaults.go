package database

// MigrateLegacyRunSettings replaces the old per-key defaults, including
// literal environment variables, with a single safe record and an encrypted
// archive. The old data remains readable to neither the API nor the runner.
func (db *DB) MigrateLegacyRunSettings(protect func(map[string]string) ([]byte, string, error)) error {
	tx, err := db.conn.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	const legacyKeys = "('run_default_env_vars','run_default_output_args','run_default_use_output','run_default_image_url','run_default_use_image')"
	query := "SELECT key, value FROM settings WHERE key IN " + legacyKeys
	if db.driver == "postgres" {
		query += " ORDER BY key FOR UPDATE"
	}
	rows, err := tx.Query(query)
	if err != nil {
		return err
	}
	old := make(map[string]string)
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			rows.Close()
			return err
		}
		old[key] = value
	}
	err = rows.Err()
	rows.Close()
	if err != nil || len(old) == 0 {
		return err
	}
	replacement, archive, err := protect(old)
	if err != nil {
		return err
	}
	insert := db.rebind("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING")
	if _, err := tx.Exec(insert, "run_defaults_legacy_encrypted", archive); err != nil {
		return err
	}
	if _, err := tx.Exec(insert, "run_defaults_v2", string(replacement)); err != nil {
		return err
	}
	if _, err := tx.Exec("DELETE FROM settings WHERE key IN " + legacyKeys); err != nil {
		return err
	}
	return tx.Commit()
}
