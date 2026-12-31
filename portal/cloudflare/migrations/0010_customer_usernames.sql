ALTER TABLE customers RENAME COLUMN email TO legacy_login_identifier;

ALTER TABLE customers ADD COLUMN username TEXT;
ALTER TABLE customers ADD COLUMN email TEXT;
ALTER TABLE customers ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0
    CHECK (must_change_password IN (0, 1));

UPDATE customers
SET username = 'legacy-' || lower(substr(replace(id, '-', ''), 1, 16)),
    email = legacy_login_identifier;

CREATE UNIQUE INDEX customers_username
    ON customers(username COLLATE NOCASE);

CREATE UNIQUE INDEX customers_email
    ON customers(email COLLATE NOCASE)
    WHERE email IS NOT NULL;
