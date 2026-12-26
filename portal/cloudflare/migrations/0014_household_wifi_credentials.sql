CREATE TABLE household_wifi_credentials (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    member_name TEXT NOT NULL,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'revoked')),
    created_by_admin_id TEXT REFERENCES admins(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
);

CREATE INDEX household_wifi_credentials_household_status
    ON household_wifi_credentials(household_id, status, created_at DESC);
