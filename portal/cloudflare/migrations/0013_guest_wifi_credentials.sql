CREATE TABLE guest_wifi_credentials (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    created_by_admin_id TEXT REFERENCES admins(id) ON DELETE SET NULL,
    guest_name TEXT NOT NULL,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'expired', 'revoked')),
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    CHECK (julianday(expires_at) > julianday(created_at)),
    CHECK (julianday(expires_at) <= julianday(created_at) + 5)
);

CREATE INDEX guest_wifi_credentials_household_expiry
    ON guest_wifi_credentials(household_id, status, expires_at);
