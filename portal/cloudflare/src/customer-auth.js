const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

const SESSION_SECONDS = 60 * 60 * 24 * 14;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 5;
const PASSWORD_ITERATIONS = 100_000;
const MAX_BODY_BYTES = 4096;
const encoder = new TextEncoder();

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...jsonHeaders, ...headers },
  });
}

function cookieName(request) {
  return new URL(request.url).protocol === "https:"
    ? "__Host-fastconnect-customer"
    : "fastconnect-customer";
}

function sessionCookie(request, token, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${cookieName(request)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function clearSessionCookie(request) {
  return sessionCookie(request, "", 0);
}

function readCookie(request, name) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator >= 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

function hasSameOrigin(request) {
  return request.headers.get("origin") === new URL(request.url).origin;
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return null;
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_BODY_BYTES) return null;

  try {
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_BODY_BYTES) return null;
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeBase64Url(value) {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

async function digest(value) {
  return encodeBase64Url(new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(value)),
  ));
}

async function derivePassword(password, salt, iterations) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return encodeBase64Url(new Uint8Array(bits));
}

export async function createPasswordHash(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt, PASSWORD_ITERATIONS);
  return `pbkdf2-sha256$${PASSWORD_ITERATIONS}$${encodeBase64Url(salt)}$${hash}`;
}

function constantTimeEqual(left, right) {
  const length = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

async function verifyPassword(password, record) {
  const [algorithm, iterationsValue, saltValue, expected] = String(record ?? "").split("$");
  const iterations = Number(iterationsValue);
  if (
    algorithm !== "pbkdf2-sha256" ||
    !Number.isSafeInteger(iterations) ||
    iterations < 100_000 ||
    iterations > 1_000_000 ||
    !saltValue ||
    !expected
  ) {
    return false;
  }

  try {
    const actual = await derivePassword(password, decodeBase64Url(saltValue), iterations);
    return constantTimeEqual(encoder.encode(actual), encoder.encode(expected));
  } catch {
    return false;
  }
}

function validEmail(value) {
  return typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function normalizeUsername(value) {
  if (typeof value !== "string") return null;
  const username = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) ? username : null;
}

function validWifiPassword(value) {
  return typeof value === "string" && value.length >= 8 && value.length <= 256;
}

function validPassword(value) {
  return typeof value === "string" && value.length >= 12 && value.length <= 256;
}

function normalizeName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ");
  return name.length >= 2 && name.length <= 100 ? name : null;
}

function loginKey(identifier) {
  return `login:${identifier.toLowerCase()}`;
}

async function isRateLimited(db, key, now) {
  const row = await db
    .prepare("SELECT failures, window_started_at FROM customer_login_attempts WHERE attempt_key = ?")
    .bind(key)
    .first();

  if (!row) return false;
  const started = Date.parse(row.window_started_at);
  if (!Number.isFinite(started) || now.getTime() - started >= LOGIN_WINDOW_MS) return false;
  return row.failures >= MAX_LOGIN_FAILURES;
}

async function recordLoginFailure(db, key, now) {
  const current = await db
    .prepare("SELECT failures, window_started_at FROM customer_login_attempts WHERE attempt_key = ?")
    .bind(key)
    .first();
  const windowStart = current && now.getTime() - Date.parse(current.window_started_at) < LOGIN_WINDOW_MS
    ? current.window_started_at
    : now.toISOString();
  const failures = windowStart === current?.window_started_at ? current.failures + 1 : 1;

  await db.prepare(
    `INSERT INTO customer_login_attempts (attempt_key, failures, window_started_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(attempt_key) DO UPDATE SET
       failures = excluded.failures,
       window_started_at = excluded.window_started_at,
       updated_at = excluded.updated_at`,
  ).bind(key, failures, windowStart, now.toISOString()).run();
}

async function clearLoginFailures(db, key) {
  await db.prepare("DELETE FROM customer_login_attempts WHERE attempt_key = ?").bind(key).run();
}

export async function getCurrentCustomer(request, db) {
  const token = readCookie(request, cookieName(request));
  if (!token || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;

  const tokenHash = await digest(token);
  const now = new Date().toISOString();
  const customer = await db.prepare(
    `SELECT customers.id, customers.username, customers.email, customers.full_name,
            customers.phone_number, customers.status, customers.email_verified_at,
            customers.must_change_password, customer_sessions.id AS session_id
     FROM customer_sessions
     JOIN customers ON customers.id = customer_sessions.customer_id
     WHERE customer_sessions.token_hash = ?
       AND customer_sessions.revoked_at IS NULL
       AND customer_sessions.expires_at > ?
       AND customers.status = 'active'`,
  ).bind(tokenHash, now).first();

  if (!customer) return null;

  await db.prepare(
    "UPDATE customer_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL",
  ).bind(now, customer.session_id).run();

  return {
    id: customer.id,
    username: customer.username,
    email: customer.email,
    fullName: customer.full_name,
    phoneNumber: customer.phone_number,
    emailVerified: Boolean(customer.email_verified_at),
    mustChangePassword: Boolean(customer.must_change_password),
  };
}


const EMAIL_TOKEN_SECONDS = {
  verify_email: 60 * 60 * 24,
  password_reset: 60 * 30,
};

function createOpaqueToken() {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sendSecurityEmail(env, to, subject, text) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return false;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text }),
  });
  if (!response.ok) {
    // Do not log provider response bodies: they may contain personal data.
    throw new Error(`Transactional email delivery failed with status ${response.status}`);
  }
  return true;
}

async function issueEmailToken(request, env, db, customer, purpose) {
  const token = createOpaqueToken();
  const tokenHash = await digest(token);
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + EMAIL_TOKEN_SECONDS[purpose] * 1000,
  ).toISOString();
  const nowIso = now.toISOString();

  await db.prepare(
    `UPDATE customer_email_tokens
     SET used_at = ?
     WHERE customer_id = ? AND purpose = ? AND used_at IS NULL`,
  ).bind(nowIso, customer.id, purpose).run();

  await db.prepare(
    `INSERT INTO customer_email_tokens
       (id, customer_id, purpose, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), customer.id, purpose, tokenHash, expiresAt, nowIso).run();

  const link = new URL("/account.html", request.url);
  link.searchParams.set(purpose === "verify_email" ? "verifyEmail" : "resetPassword", token);
  const subject = purpose === "verify_email"
    ? "Verify your FastConnect email"
    : "Reset your FastConnect password";
  const instruction = purpose === "verify_email"
    ? "Use this link to verify your FastConnect email address."
    : "Use this link to choose a new FastConnect password.";
  const expiry = purpose === "verify_email" ? "24 hours" : "30 minutes";
  let delivered = false;
  try {
    delivered = await sendSecurityEmail(
      env,
      customer.email,
      subject,
      `${instruction}\n\n${link.toString()}\n\nThis link expires in ${expiry}. If you did not request this, you can ignore this email.`,
    );
  } catch {
    // The account/token remain valid; email can be retried after provider recovery.
    delivered = false;
  }
  return { delivered };
}

async function verifyEmail(request, _env, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const body = await readJson(request);
  const token = body?.token;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
    return jsonResponse({ error: "This verification link is invalid or expired." }, 400);
  }

  const tokenHash = await digest(token);
  const now = new Date().toISOString();
  const record = await db.prepare(
    `SELECT customer_email_tokens.id, customer_email_tokens.customer_id
     FROM customer_email_tokens
     WHERE token_hash = ? AND purpose = 'verify_email'
       AND used_at IS NULL AND expires_at > ?`,
  ).bind(tokenHash, now).first();
  if (!record) return jsonResponse({ error: "This verification link is invalid or expired." }, 400);

  const consumed = await db.prepare(
    "UPDATE customer_email_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?",
  ).bind(now, record.id, now).run();
  if (consumed.meta?.changes !== 1) {
    return jsonResponse({ error: "This verification link is invalid or expired." }, 400);
  }

  await db.batch([
    db.prepare(
      "UPDATE customers SET email_verified_at = ?, updated_at = ? WHERE id = ?",
    ).bind(now, now, record.customer_id),
    db.prepare(
      `INSERT INTO account_audit_logs
       (id, customer_id, actor_type, actor_id, action, details, created_at)
       VALUES (?, ?, 'customer', ?, 'email_verified', '{}', ?)`,
    ).bind(crypto.randomUUID(), record.customer_id, record.customer_id, now),
  ]);
  return jsonResponse({ verified: true, message: "Your email address has been verified." });
}

async function requestPasswordReset(request, env, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const body = await readJson(request);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!validEmail(email)) return jsonResponse({ error: "Enter a valid email address." }, 400);

  const attemptKey = `password-reset:${email}`;
  const nowDate = new Date();
  if (await isRateLimited(db, attemptKey, nowDate)) {
    return jsonResponse({
      accepted: true,
      message: "If an active account exists for that address, password-reset instructions will be sent.",
    });
  }
  await recordLoginFailure(db, attemptKey, nowDate);

  const customer = await db.prepare(
    "SELECT id, email FROM customers WHERE email = ? COLLATE NOCASE AND status = 'active'",
  ).bind(email).first();
  if (customer) {
    await issueEmailToken(request, env, db, customer, "password_reset");
  }
  return jsonResponse({
    accepted: true,
    message: "If an active account exists for that address, password-reset instructions will be sent.",
  });
}

async function resetPassword(request, _env, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const body = await readJson(request);
  const token = body?.token;
  const password = body?.password;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(token) || !validPassword(password)) {
    return jsonResponse({ error: "The reset link or new password is invalid." }, 400);
  }

  const tokenHash = await digest(token);
  const now = new Date().toISOString();
  const record = await db.prepare(
    `SELECT id, customer_id FROM customer_email_tokens
     WHERE token_hash = ? AND purpose = 'password_reset'
       AND used_at IS NULL AND expires_at > ?`,
  ).bind(tokenHash, now).first();
  if (!record) return jsonResponse({ error: "This reset link is invalid or expired." }, 400);

  const passwordHash = await createPasswordHash(password);
  const consumed = await db.prepare(
    "UPDATE customer_email_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?",
  ).bind(now, record.id, now).run();
  if (consumed.meta?.changes !== 1) {
    return jsonResponse({ error: "This reset link is invalid or expired." }, 400);
  }

  await db.batch([
    db.prepare(
      "UPDATE customers SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?",
    ).bind(passwordHash, now, record.customer_id),
    db.prepare(
      "UPDATE customer_sessions SET revoked_at = ? WHERE customer_id = ? AND revoked_at IS NULL",
    ).bind(now, record.customer_id),
    db.prepare(
      `INSERT INTO account_audit_logs
       (id, customer_id, actor_type, actor_id, action, details, created_at)
       VALUES (?, ?, 'customer', ?, 'password_reset', '{}', ?)`,
    ).bind(crypto.randomUUID(), record.customer_id, record.customer_id, now),
  ]);
  return jsonResponse({ reset: true, signInRequired: true });
}

export async function createCustomerPasswordHash(password) {
  return createPasswordHash(password);
}

async function changeInitialPassword(request, _env, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const customer = await getCurrentCustomer(request, db);
  if (!customer) return jsonResponse({ error: "Sign in to change your password." }, 401);
  if (!customer.mustChangePassword) {
    return jsonResponse({ error: "A first-sign-in password change is not required." }, 409);
  }

  const body = await readJson(request);
  if (!validPassword(body?.password)) {
    return jsonResponse({ error: "Choose a password with at least 12 characters." }, 400);
  }

  const now = new Date().toISOString();
  const passwordHash = await createPasswordHash(body.password);
  const updated = await db.prepare(
    `UPDATE customers
     SET password_hash = ?, must_change_password = 0, updated_at = ?
     WHERE id = ? AND must_change_password = 1`,
  ).bind(passwordHash, now, customer.id).run();
  if (updated.meta?.changes !== 1) {
    return jsonResponse({ error: "Your password was already updated. Sign in again." }, 409);
  }

  await db.prepare(
    `INSERT INTO account_audit_logs
       (id, customer_id, actor_type, actor_id, action, details, created_at)
     VALUES (?, ?, 'customer', ?, 'initial_password_changed', '{}', ?)`,
  ).bind(crypto.randomUUID(), customer.id, customer.id, now).run();

  return jsonResponse({ changed: true });
}

async function getCustomerWifiCredentials(request, _env, db) {
  const customer = await getCurrentCustomer(request, db);
  if (!customer) return jsonResponse({ error: "Sign in to manage your Wi-Fi password." }, 401);
  if (customer.mustChangePassword) {
    return jsonResponse({ error: "Change your temporary website password first." }, 403);
  }

  const familyCredential = await db.prepare(
    "SELECT username FROM customer_wifi_credentials WHERE customer_id = ?",
  ).bind(customer.id).first();
  const now = new Date().toISOString();
  const { results: subscriptionCredentials } = await db.prepare(
    `SELECT subscription_wifi_credentials.subscription_id, subscription_wifi_credentials.username,
            plans.name AS plan_name, subscriptions.started_at, subscriptions.expires_at
     FROM subscription_wifi_credentials
     JOIN subscriptions ON subscriptions.id = subscription_wifi_credentials.subscription_id
     JOIN plans ON plans.id = subscriptions.plan_id
     WHERE subscription_wifi_credentials.customer_id = ?
       AND subscriptions.status = 'active'
       AND subscriptions.expires_at > ?
     ORDER BY subscriptions.started_at ASC, subscriptions.created_at ASC`,
  ).bind(customer.id, now).all();
  const credentials = [
    ...(familyCredential
      ? [{ id: "family", label: "Family access", username: familyCredential.username }]
      : []),
    ...subscriptionCredentials.map((credential) => ({
      id: credential.subscription_id,
      planName: credential.plan_name,
      expiresAt: credential.expires_at,
      username: credential.username,
    })),
  ];
  return jsonResponse({
    configured: credentials.length > 0,
    credentials,
  });
}

async function changeCustomerWifiPassword(request, _env, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const customer = await getCurrentCustomer(request, db);
  if (!customer) return jsonResponse({ error: "Sign in to change your Wi-Fi password." }, 401);
  if (customer.mustChangePassword) {
    return jsonResponse({ error: "Change your temporary website password first." }, 403);
  }

  const body = await readJson(request);
  if (
    typeof body?.currentPassword !== "string" ||
    body.currentPassword.length < 1 ||
    body.currentPassword.length > 256 ||
    typeof body?.credentialId !== "string" ||
    body.credentialId.length > 64 ||
    !validWifiPassword(body?.password)
  ) {
    return jsonResponse({ error: "Enter your current website password and a Wi-Fi password of at least 8 characters." }, 400);
  }

  const attemptKey = `wifi-password:${customer.id}`;
  const now = new Date();
  if (await isRateLimited(db, attemptKey, now)) {
    return jsonResponse({ error: "Too many password attempts. Try again in 15 minutes." }, 429);
  }

  const account = await db.prepare(
    "SELECT password_hash FROM customers WHERE id = ? AND status = 'active'",
  ).bind(customer.id).first();
  if (!account || !await verifyPassword(body.currentPassword, account.password_hash)) {
    await recordLoginFailure(db, attemptKey, now);
    return jsonResponse({ error: "Your current website password is incorrect." }, 403);
  }
  await clearLoginFailures(db, attemptKey);

  const isFamilyCredential = body.credentialId === "family";
  const credential = isFamilyCredential
    ? await db.prepare(
        "SELECT username FROM customer_wifi_credentials WHERE customer_id = ?",
      ).bind(customer.id).first()
    : await db.prepare(
        `SELECT subscription_wifi_credentials.username
         FROM subscription_wifi_credentials
         JOIN subscriptions ON subscriptions.id = subscription_wifi_credentials.subscription_id
         WHERE subscription_wifi_credentials.subscription_id = ?
           AND subscription_wifi_credentials.customer_id = ?
           AND subscriptions.status = 'active'
           AND subscriptions.expires_at > ?`,
      ).bind(body.credentialId, customer.id, now.toISOString()).first();
  if (!credential) {
    return jsonResponse({ error: "That Wi-Fi credential is no longer available to update." }, 409);
  }

  const passwordHash = await createPasswordHash(body.password);
  const updatedAt = now.toISOString();
  const update = isFamilyCredential
    ? await db.prepare(
        `UPDATE customer_wifi_credentials
         SET password_hash = ?, updated_at = ?
         WHERE customer_id = ?`,
      ).bind(passwordHash, updatedAt, customer.id).run()
    : await db.prepare(
        `UPDATE subscription_wifi_credentials
         SET password_hash = ?, updated_at = ?
         WHERE subscription_id = ? AND customer_id = ?`,
      ).bind(passwordHash, updatedAt, body.credentialId, customer.id).run();
  if (Number(update?.meta?.changes ?? update?.changes ?? 0) !== 1) {
    return jsonResponse({ error: "Wi-Fi credentials could not be updated. Try again." }, 409);
  }

  await db.prepare(
    `INSERT INTO account_audit_logs
       (id, customer_id, actor_type, actor_id, action, details, created_at)
     VALUES (?, ?, 'customer', ?, 'wifi_password_changed', ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    customer.id,
    customer.id,
    JSON.stringify({ subscriptionId: isFamilyCredential ? null : body.credentialId }),
    updatedAt,
  ).run();

  return jsonResponse({
    changed: true,
    username: credential.username,
    routerConnected: false,
    message: "Your Wi-Fi password was updated. An existing network session cannot be ended until router integration is connected.",
  });
}

async function register(request, env, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const body = await readJson(request);
  const fullName = normalizeName(body?.fullName);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const providedUsername = body?.username;
  const username = providedUsername === undefined && email && validEmail(email)
    ? `user-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
    : normalizeUsername(providedUsername);
  const phoneNumber = typeof body?.phoneNumber === "string" ? body.phoneNumber.trim() : null;

  if (
    !fullName ||
    !username ||
    (body?.email !== undefined && typeof body.email !== "string") ||
    (email !== "" && !validEmail(email)) ||
    !validPassword(body?.password)
  ) {
    return jsonResponse({
      error: "Enter your name, a valid username, an optional valid email address, and a password of at least 12 characters.",
    }, 400);
  }
  if (phoneNumber && !/^\+?2376\d{8}$/.test(phoneNumber.replace(/[\s()-]/g, ""))) {
    return jsonResponse({ error: "Enter a valid Cameroon mobile number or leave it blank." }, 400);
  }

  const customerId = crypto.randomUUID();
  const passwordHash = await createPasswordHash(body.password);
  const now = new Date().toISOString();

  try {
    await db.prepare(
      `INSERT INTO customers
         (id, legacy_login_identifier, username, email, full_name, phone_number,
          password_hash, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).bind(
      customerId,
      username,
      username,
      email || null,
      fullName,
      phoneNumber ? phoneNumber.replace(/[\s()-]/g, "") : null,
      passwordHash,
      now,
      now,
    ).run();
  } catch (error) {
    if (String(error?.message ?? "").includes("UNIQUE constraint failed")) {
      return jsonResponse({ error: "That username or email is already in use." }, 409);
    }
    throw error;
  }

  await db.prepare(
    `INSERT INTO account_audit_logs (id, customer_id, actor_type, actor_id, action, details, created_at)
     VALUES (?, ?, 'customer', ?, 'account_registered', ?, ?)`,
  ).bind(
    crypto.randomUUID(),
    customerId,
    customerId,
    JSON.stringify({ username, email: email || null }),
    now,
  ).run();

  const emailDelivery = email
    ? await issueEmailToken(
        request,
        env,
        db,
        { id: customerId, email },
        "verify_email",
      )
    : { delivered: false };

  return jsonResponse({
    created: true,
    customer: {
      id: customerId,
      username,
      email: email || null,
      fullName,
      phoneNumber: phoneNumber || null,
    },
    emailVerification: !email ? "not_provided" : emailDelivery.delivered ? "sent" : "not_configured",
    message: !email
      ? "Account created. Save your username; password recovery will require administrator help."
      : emailDelivery.delivered
        ? "Account created. Check your inbox for an email verification link."
        : "Account created. Email delivery is not configured yet, so verification email was not sent.",
  }, 201);
}

async function login(request, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const body = await readJson(request);
  const identifierValue = typeof body?.login === "string" ? body.login : body?.email;
  const identifier = typeof identifierValue === "string"
    ? identifierValue.trim().toLowerCase()
    : "";
  const password = body?.password;
  if (
    !(normalizeUsername(identifier) || validEmail(identifier)) ||
    typeof password !== "string" ||
    password.length > 256
  ) {
    return jsonResponse({ error: "Enter a valid username or email and password." }, 400);
  }

  const key = loginKey(identifier);
  const nowDate = new Date();
  if (await isRateLimited(db, key, nowDate)) {
    return jsonResponse({ error: "Too many sign-in attempts. Try again in 15 minutes." }, 429);
  }

  const customer = await db.prepare(
    `SELECT id, username, email, full_name, phone_number, password_hash, status,
            must_change_password
     FROM customers
     WHERE username = ? COLLATE NOCASE
        OR email = ? COLLATE NOCASE
        OR legacy_login_identifier = ? COLLATE NOCASE
     LIMIT 1`,
  ).bind(identifier, identifier, identifier).first();

  const verified = await verifyPassword(password, customer?.password_hash);
  if (!customer || customer.status !== "active" || !verified) {
    await recordLoginFailure(db, key, nowDate);
    return jsonResponse({ error: "Username, email, or password is incorrect." }, 401);
  }

  await clearLoginFailures(db, key);

  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = encodeBase64Url(tokenBytes);
  const tokenHash = await digest(token);
  const now = nowDate.toISOString();
  const expiresAt = new Date(nowDate.getTime() + SESSION_SECONDS * 1000).toISOString();
  const sessionId = crypto.randomUUID();

  await db.batch([
    db.prepare(
      "UPDATE customer_sessions SET revoked_at = ? WHERE customer_id = ? AND revoked_at IS NULL",
    ).bind(now, customer.id),
    db.prepare(
      `INSERT INTO customer_sessions (id, customer_id, token_hash, expires_at, last_seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(sessionId, customer.id, tokenHash, expiresAt, now, now),
    db.prepare(
      `INSERT INTO account_audit_logs (id, customer_id, actor_type, actor_id, action, details, created_at)
       VALUES (?, ?, 'customer', ?, 'account_login', '{}', ?)`,
    ).bind(crypto.randomUUID(), customer.id, customer.id, now),
  ]);

  return jsonResponse({
    authenticated: true,
    customer: {
      id: customer.id,
      username: customer.username,
      email: customer.email,
      fullName: customer.full_name,
      phoneNumber: customer.phone_number,
      mustChangePassword: Boolean(customer.must_change_password),
    },
  }, 200, { "set-cookie": sessionCookie(request, token, SESSION_SECONDS) });
}

async function session(request, db) {
  const customer = await getCurrentCustomer(request, db);
  return customer
    ? jsonResponse({ authenticated: true, customer })
    : jsonResponse({ authenticated: false, customer: null }, 200, {
        "set-cookie": clearSessionCookie(request),
      });
}

async function logout(request, db) {
  if (!hasSameOrigin(request)) return jsonResponse({ error: "Request origin rejected" }, 403);
  const token = readCookie(request, cookieName(request));
  if (token && /^[A-Za-z0-9_-]{40,64}$/.test(token)) {
    const tokenHash = await digest(token);
    const now = new Date().toISOString();
    await db.prepare(
      "UPDATE customer_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
    ).bind(now, tokenHash).run();
  }
  return jsonResponse({ loggedOut: true }, 200, { "set-cookie": clearSessionCookie(request) });
}

async function listCustomerSubscriptions(request, db) {
  const customer = await getCurrentCustomer(request, db);
  if (!customer) {
    return jsonResponse({ error: "Sign in to view your subscriptions." }, 401, {
      "set-cookie": clearSessionCookie(request),
    });
  }
  if (customer.mustChangePassword) {
    return jsonResponse({ error: "Change your temporary password before viewing subscriptions." }, 403);
  }

  const { results } = await db.prepare(
    `SELECT subscriptions.id, subscriptions.status, subscriptions.started_at,
            subscriptions.expires_at, plans.id AS plan_id, plans.name AS plan_name,
            plans.days AS plan_days, orders.reference AS order_reference,
            orders.amount_xaf, orders.created_at AS ordered_at,
            devices.device_name, devices.mac_address,
            subscription_wifi_credentials.username AS wifi_username
     FROM subscriptions
     JOIN orders ON orders.id = subscriptions.order_id
     JOIN plans ON plans.id = subscriptions.plan_id
     JOIN devices ON devices.id = subscriptions.device_id
     LEFT JOIN subscription_wifi_credentials
       ON subscription_wifi_credentials.subscription_id = subscriptions.id
     WHERE subscriptions.customer_id = ?
     ORDER BY subscriptions.created_at DESC
     LIMIT 100`,
  ).bind(customer.id).all();

  return jsonResponse({
    subscriptions: results.map((row) => ({
      id: row.id,
      status: row.status === "active"
        ? row.started_at > new Date().toISOString()
          ? "scheduled"
          : row.expires_at <= new Date().toISOString()
            ? "expired"
            : "active"
        : row.status,
      startedAt: row.started_at,
      expiresAt: row.expires_at,
      deviceName: row.device_name,
      macAddress: row.mac_address,
      plan: { id: row.plan_id, name: row.plan_name, days: row.plan_days },
      orderReference: row.order_reference,
      amountXaf: row.amount_xaf,
      orderedAt: row.ordered_at,
      wifiUsername: row.wifi_username,
    })),
  });
}

async function listCustomerOrders(request, db) {
  const customer = await getCurrentCustomer(request, db);
  if (!customer) {
    return jsonResponse({ error: "Sign in to view your purchase history." }, 401, {
      "set-cookie": clearSessionCookie(request),
    });
  }
  if (customer.mustChangePassword) {
    return jsonResponse({ error: "Change your temporary password before viewing purchase history." }, 403);
  }

  const { results } = await db.prepare(
    `SELECT orders.reference, orders.status AS order_status, orders.amount_xaf,
            orders.created_at AS ordered_at, plans.name AS plan_name,
            plans.days AS plan_days, devices.device_name,
            substr(devices.mac_address, -5) AS device_suffix,
            payments.status AS payment_status, payments.created_at AS payment_created_at,
            (SELECT COUNT(*) FROM payments AS attempts WHERE attempts.order_id = orders.id)
              AS payment_attempts,
            subscriptions.started_at AS subscription_started_at,
            subscriptions.expires_at AS subscription_expires_at
     FROM orders
     JOIN plans ON plans.id = orders.plan_id
     JOIN devices ON devices.id = orders.device_id
     LEFT JOIN payments ON payments.id = (
       SELECT payment.id
       FROM payments AS payment
       WHERE payment.order_id = orders.id
       ORDER BY CASE payment.status
         WHEN 'pending' THEN 0
         WHEN 'successful' THEN 1
         ELSE 2
       END, payment.created_at DESC
       LIMIT 1
     )
     LEFT JOIN subscriptions ON subscriptions.order_id = orders.id
     WHERE orders.customer_id = ?
     ORDER BY orders.created_at DESC, orders.id DESC
     LIMIT 100`,
  ).bind(customer.id).all();

  return jsonResponse({
    orders: results.map((order) => ({
      reference: order.reference,
      orderStatus: order.order_status,
      paymentStatus: order.order_status === "paid" ? "successful" : order.payment_status ?? "not_started",
      paymentAttempts: order.payment_attempts,
      paymentUpdatedAt: order.payment_created_at,
      amountXaf: order.amount_xaf,
      orderedAt: order.ordered_at,
      deviceName: order.device_name,
      deviceSuffix: order.device_suffix,
      plan: { name: order.plan_name, days: order.plan_days },
      subscriptionStartedAt: order.subscription_started_at,
      subscriptionExpiresAt: order.subscription_expires_at,
    })),
  });
}

export async function handleCustomerAuthRequest(request, env, db, pathname) {
  if (!db || typeof db.prepare !== "function") {
    throw new Error("Cloudflare D1 binding DB is unavailable for customer accounts");
  }

  const routes = new Map([
    ["/api/account/register", { method: "POST", handler: register }],
    ["/api/account/verify-email", { method: "POST", handler: verifyEmail }],
    ["/api/account/password-reset/request", { method: "POST", handler: requestPasswordReset }],
    ["/api/account/password-reset/confirm", { method: "POST", handler: resetPassword }],
    ["/api/account/password/change-initial", { method: "POST", handler: changeInitialPassword }],
    ["/api/account/wifi-credentials", {
      methods: ["GET", "POST"],
      handler: (request, env, db) => request.method === "GET"
        ? getCustomerWifiCredentials(request, env, db)
        : changeCustomerWifiPassword(request, env, db),
    }],
    ["/api/account/login", { method: "POST", handler: (request, _env, db) => login(request, db) }],
    ["/api/account/session", { method: "GET", handler: (request, _env, db) => session(request, db) }],
    ["/api/account/subscriptions", { method: "GET", handler: (request, _env, db) => listCustomerSubscriptions(request, db) }],
    ["/api/account/orders", { method: "GET", handler: (request, _env, db) => listCustomerOrders(request, db) }],
    ["/api/account/logout", { method: "POST", handler: (request, _env, db) => logout(request, db) }],
  ]);
  const route = routes.get(pathname);
  if (!route) return jsonResponse({ error: "Not found" }, 404);
  if (route.method && request.method !== route.method) {
    return jsonResponse({ error: "Method not allowed" }, 405, { allow: route.method });
  }
  if (route.methods && !route.methods.includes(request.method)) {
    return jsonResponse({ error: "Method not allowed" }, 405, { allow: route.methods.join(", ") });
  }

  const health = await db.prepare("SELECT 1 AS ok").first();
  if (health?.ok !== 1) throw new Error("D1 health check failed");
  return route.handler(request, env, db);
}
