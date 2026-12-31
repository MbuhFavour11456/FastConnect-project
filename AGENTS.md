# FastConnect project guidance

## Product and current direction

FastConnect is a Starlink subscription platform for the project's tenants. Tenants connect to the Wi-Fi network, see a captive portal, and can sign in with their Wi-Fi credentials or follow the buy-bundle path to select a plan, sign in or create a website account, and pay. During checkout, the tenant chooses their own Wi-Fi username and password in the form; these credentials are separate from their FastConnect account credentials.

Website accounts and Wi-Fi credentials are separate identities with separate purposes. A website account is used for the FastConnect portal. Wi-Fi credentials authorize network access after a subscription or household entitlement is active.

Guest access is an explicit exception to the website-account requirement: an administrator can issue a guest a separate Wi-Fi username and password directly, with a 1–5 day expiry. Guests do not create or use FastConnect accounts. Do not add guest-pass codes or self-service guest redemption; direct admin-issued guest credentials are the chosen flow. These records still need router integration before they can authorize a real Wi-Fi connection.

Cash vouchers are administrator bookkeeping for cash payments already collected. Voucher redemption in checkout is out of scope because it adds complexity to the checkout and payment lifecycle. Tenants use the existing Mobile Money checkout for paid subscriptions; do not add voucher redemption without a new product decision.

Customers can change their Wi-Fi password from the signed-in account page after confirming their current FastConnect password. The saved password is hashed. While router integration is absent, this change cannot end an existing network session.

The current admin login policy requires passwords of at least 12 characters. Local admin test credentials follow that policy even when a test-data request sets a shorter limit for tenant credentials. Bootstrap or local seed code must store only a password hash, never plaintext. There is no public first-admin setup page or API. An operator initializes the first admin from an interactive terminal with npm run admin:create -- --local (or explicitly --remote); the command inserts only while the admins table is empty, and normal sign-in is used afterward.

Cloudflare Workers Web Crypto rejects PBKDF2 iteration counts above 100,000. Customer password hashing and verification must stay within that runtime limit; keep a regression assertion so Node-only tests do not miss this Worker constraint.

The network owner can provision one separate, non-expiring Wi-Fi login for each family member. Family members do not need FastConnect website accounts; the household flow stores only a name and Wi-Fi credential. Family access is free because they own the network. Keep access individual and revocable; do not replace it with a shared family login.

Admin-generated family Wi-Fi usernames and passwords are each exactly five characters, generated independently with cryptographic randomness from uppercase letters, lowercase letters, and digits. Exclude visually ambiguous `I`, `O`, `l`, `o`, `0`, and `1`; use unbiased character selection. Store only password hashes and show the credentials once. This short format does not apply to paid checkout credentials. Expiring guest Wi-Fi credentials use the same five-character username and password format as family credentials and keep their separate 1–5 day expiry. Router integration must enforce login throttling or lockout because five-character Wi-Fi passwords have limited guessing resistance.

Paid access follows a device-seat model: one customer account can own multiple paid subscriptions, each with its own Wi-Fi credential and expiry. A credential allows one active device session. Different paid seats can be active at the same time, so a tenant can pay for a phone and a laptop seat. A renewal for the same device extends that seat after its current paid time; a new device gets a separate seat. Family credentials remain separately provisioned and free.

Each paid subscription credential should have one active network session. A new login using the same credential must disconnect the old session before the new one is considered active; different paid seats on the same customer account can remain active concurrently. Tenants must not share paid access, including by using a phone's Wi-Fi hotspot. Treat anti-tethering as a required router policy and validate its behavior against the actual router and client devices. Do not promise that a database rule or portal-only check enforces network access.

## Continue existing work

This is an established project. Preserve the existing product behavior, implementation, and visual direction. Do not scaffold a replacement, rewrite working areas, or redesign a screen unless a demonstrated problem requires a focused change. Prefer the smallest change that fixes a real issue.

Before editing, inspect `git status` and relevant diffs. Existing uncommitted changes may be the user's active work: preserve them, build on them, and do not reset, overwrite, or clean them up. If an apparent issue may be intentional or its source is unclear, inspect its history and surrounding code before changing it.

## Architecture

- `portal/cloudflare/` contains the Cloudflare Worker, D1 migrations, and Worker tests.
- `portal/public/` contains the static customer and administrator portal, including the captive Wi-Fi sign-in page.
- The legacy PHP application is separate. Do not modify it for portal work unless the user asks.
- The development Worker uses the `fastconnect-dev` D1 database and serves the static assets in `portal/public/`.
- `portal/cloudflare/README.md` is the detailed operational and feature reference. Keep it accurate when behavior or setup changes.
- D1 changes belong in new, sequential migrations under `portal/cloudflare/migrations/`. Do not edit an already applied migration to change deployed schema history.

## Router boundary

The portal and database foundation are in progress, but live router authorization is not connected. Current account, subscription, household, and entitlement records do not by themselves grant Wi-Fi access. Subscription expiry can queue router commands, but they remain queued until a router integration exists.

Complete the router-independent staging review and payment/account checks before beginning router integration. MikroTik integration is the final major implementation phase. Until the user explicitly starts that phase, do not write or apply router-specific code or configuration. Keep existing integration points explicit and testable. Do not invent router responses or mark a network session active as if a real router confirmed it.

Known hardware: MikroTik hAP lite (RB941-2nD), running RouterOS 6.49.21. Network topology and existing Hotspot configuration are not yet confirmed. Before the final integration phase, confirm the WAN/LAN port layout, any separate access points, and supported enforcement behavior. Anti-tethering and single-session enforcement must be verified on the real network; router behavior can vary by configuration and client device.

## Current staging acceptance handoff (2026-12-30)

- Staging Worker URL: `https://fastconnect-dev.mbuhfavour9.workers.dev`. Router integration has not started, and no router configuration was changed.
- Staging acceptance exercised customer registration, sign-in, plan selection, sandbox payment polling, and purchase history. A sandbox checkout completed successfully and its order/subscription state appeared as paid/active. This is not a real payment and does not grant live Wi-Fi access while router integration is absent.
- Staging exposed a Cloudflare Web Crypto limit: PBKDF2 iteration counts above 100,000 fail. Customer password hashing now uses 100,000 iterations, and a Worker test asserts the stored hash format. The fix is deployed to staging as Worker version `388993b3-2cc3-42c9-8054-6b7133c0eab6`.
- Verification after the hashing fix: Cloudflare Worker suite passed 45/45; source/test syntax checks and `git diff --check` passed.
- Fapshi sandbox initiation and status polling succeeded. Staging probe confirmed `/api/payments/fapshi-webhook` returns `HTTP 401` without `x-wh-secret` (so `FAPSHI_WEBHOOK_SECRET` is configured), but the Fapshi dashboard webhook URL/secret match has not been confirmed. Polling worked, so this is a follow-up rather than a blocker for the router-independent review. Never record secret values here.
- Staging review status: admin-authenticated household family/guest flows have been exercised on staging (household creation, one family Wi-Fi member issued then revoked, one 3-day guest Wi-Fi credential issued then revoked), and admin sign-in works. Visual browser review of all public routes passed on desktop (`1280×900`) and mobile (`390×844`) with zero horizontal overflow; `/checkout.html` redirects signed-out visitors to `/account.html`. A minor `(optional)` label wrap on `create-account.html` was fixed locally (not yet deployed to staging).
- Next step: confirm the Fapshi sandbox dashboard webhook URL/secret match, and confirm MikroTik hAP lite (`RB941-2nD`, RouterOS `6.49.21`) topology details before starting router integration. Start router integration only when the user explicitly moves the project into that phase.

## Integrations and operational boundaries

- Fapshi is sandbox-only in this development project. Keep the base URL fixed to the sandbox and accept only documented test numbers. Do not enable live payment processing without an explicit request.
- Resend email is optional and configured through Worker secrets. Never put credentials in source code, browser code, logs, or chat. Never expose password hashes or reusable one-time secrets in logs.
- Do not apply remote D1 migrations, change Worker secrets, or deploy to Cloudflare without an explicit request.
- Do not describe development records, simulated behavior, or queued commands as live payment or network activity.

## Change and verification workflow

- Follow existing code and UI patterns. Make focused changes tied to a concrete user or correctness problem; preserve existing copy and behavior unless the requested change requires otherwise.
- Protect customer and admin boundaries, validate authorization on the server, and preserve existing rate limits, session protections, audit behavior, and credential hashing.
- The Cloudflare package scripts are `npm test`, `npm run dev`, and `npm run deploy`, run from `portal/cloudflare/`. Run or add tests when the user asks for verification or when the requested implementation depends on proving behavior. Never deploy as part of local verification.
- The repository's shell instruction is in `C:\Users\mbuhf\.codex\RTK.md`; prefix shell commands with `rtk` and use `rtk proxy` when RTK cannot identify a command.
