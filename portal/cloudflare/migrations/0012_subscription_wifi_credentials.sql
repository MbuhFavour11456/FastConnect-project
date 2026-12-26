CREATE TABLE pending_subscription_wifi_credentials (
    order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX pending_subscription_wifi_customer
    ON pending_subscription_wifi_credentials(customer_id);

CREATE TABLE subscription_wifi_credentials (
    subscription_id TEXT PRIMARY KEY REFERENCES subscriptions(id) ON DELETE CASCADE,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX subscription_wifi_credentials_customer
    ON subscription_wifi_credentials(customer_id, created_at DESC);

ALTER TABLE customer_network_sessions
    ADD COLUMN subscription_id TEXT REFERENCES subscriptions(id) ON DELETE CASCADE;

DROP INDEX customer_network_sessions_one_active_per_customer;

CREATE UNIQUE INDEX customer_network_sessions_one_active_per_subscription
    ON customer_network_sessions(subscription_id)
    WHERE status = 'active' AND subscription_id IS NOT NULL;

CREATE UNIQUE INDEX customer_network_sessions_one_active_household_per_customer
    ON customer_network_sessions(customer_id)
    WHERE status = 'active' AND subscription_id IS NULL;
