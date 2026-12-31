# FastConnect Cloudflare development app

## Deploying

From this directory, apply any pending D1 migrations and deploy the Worker:

```powershell
npx wrangler d1 migrations apply fastconnect-dev --remote
npx wrangler deploy
```

The existing PHP application is separate and is excluded from the Worker assets.
The development site does not connect to a live payment provider or router.
Its optional Fapshi integration is sandbox-only: the provider base URL is fixed
in code to `https://sandbox.fapshi.com`, and only Fapshi's documented test
phone numbers are accepted. It cannot be switched to Fapshi Live by
configuration.
The portal typography uses a self-hosted Manrope font; its SIL Open Font
License is included at `portal/public/assets/fonts/OFL-Manrope.txt`.

## Customer email verification and password recovery

The customer account API can send verification and password-reset messages
through Resend. Configure these Worker secrets before expecting delivery:

```powershell
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put EMAIL_FROM
```

Use a Resend API key and a sender address on a domain that has been verified
with Resend. The sender value should be a valid mailbox identity such as
`FastConnect <accounts@your-verified-domain.example>`; do not use a Gmail
recipient address as the sender unless the provider explicitly verifies and
permits it. Customer email addresses, when supplied, are used as recipients
for verification and password-reset messages.

The verification link expires after 24 hours. Password-reset links expire
after 30 minutes, are single-use, and successful password resets revoke all
active customer web sessions. Reset requests use a generic response so the
API does not disclose whether an email address belongs to an account. Requests
are rate-limited per email address.

Email is optional for customer accounts; customers sign in with a username.
Without an email address, password recovery must be handled by an administrator.
If email secrets are absent or the provider is unavailable, account creation
still succeeds but no message is delivered. Email verification is currently
recorded when the link is used; it is not yet a sign-in gate, preserving access
for existing accounts while the rollout is tested. Configure and test delivery
with a verified sender before production use.

## Administrator access

Admin sign-in uses the ADMIN_SESSION_SECRET Worker secret. Configure a different random value of at least 32 characters in local .dev.vars and in the deployed Worker environment. Keep it private and stable: rotating it invalidates existing sessions and prevents future voucher-code verification.

Create the first admin from an interactive operator terminal after applying the D1 migrations. From this directory, run:

~~~powershell
npm run admin:create -- --local
~~~

The command asks for a username and display name, prompts for a password without echoing it, hashes it with the same PBKDF2 format used by admin sign-in, and inserts the first admin only when the `admins` table is empty. To initialize a remote D1 database deliberately, use `npm run admin:create -- --remote` from an authenticated operator terminal. This command does not deploy the Worker. The public setup page and setup API are removed; later admin access uses the normal sign-in page at `/admin/login.html`.

The family uses the same owner credentials to access the portal. Share them only among trusted family members and change the password if it is exposed.

The owner portal includes development views for devices, subscriptions,
payments, vouchers, and audit events. Device approval, live payment processing,
router access, and voucher redemption are not available. Voucher redemption is
out of scope because it adds complexity to checkout and payment handling; cash
vouchers are for administrator bookkeeping after cash has already been
collected. Metrics and records
come from the development database and do not represent live router or
payment-provider activity. Sign-out revokes the current admin's existing
sessions. Do not reuse a personal, email, or payment password for the admin
account.

After signing in, open `/admin/account.html` to change the shared owner
password. The current password is required, and a successful change revokes all
active sessions; sign in again with the new password and share it only with
trusted family members.

Open `/admin/plans.html` to create, update, or temporarily disable Wi-Fi plans.
Unavailable plans are hidden from the public plans page but retained for order
history. Changes apply to new orders; each order retains the price recorded
when it was created.

### Fapshi sandbox setup

The checkout can start a **sandbox-only** direct payment request after a router
supplies the customer's device MAC address. Configure sandbox credentials as
Worker secrets (never put them in source code or browser code):

```powershell
npx wrangler secret put FAPSHI_API_USER
npx wrangler secret put FAPSHI_API_KEY
npx wrangler secret put FAPSHI_WEBHOOK_SECRET
```

Use credentials for a Fapshi sandbox service only. In the Fapshi dashboard,
configure its webhook URL as
`https://fastconnect-dev.mbuhfavour9.workers.dev/api/payments/fapshi-webhook`
and set the webhook secret to the same value as `FAPSHI_WEBHOOK_SECRET`.
Payment status is verified server-to-server against Fapshi sandbox before it
is recorded. Repeated status checks are throttled to stay within Fapshi's
per-transaction request limit.

Only documented test numbers are allowed: MTN success `670000000`,
`670000002`, `650000000`; MTN failure `670000001`, `670000003`, `650000001`;
Orange success `690000000`, `690000002`, `656000000`; and Orange failure
`690000001`, `690000003`, `656000001`. Fapshi documents that other sandbox
numbers can have random outcomes, so this site rejects them. No real money is
involved in sandbox transactions. A sandbox success creates development
payment/subscription records but does not grant internet access while the
router integration is absent.

Fapshi says IP allowlisting applies to transaction creation. Cloudflare
Workers do not provide a fixed outbound IP by default; if Fapshi requires an IP
allowlist for the sandbox service, confirm a compatible setup before expecting
initiation to work. Without configured sandbox secrets, payment initiation
returns an explicit unavailable response and creates no payment request.

See Fapshi's official [sandbox environment and test-number
guide](https://docs.fapshi.com/en/api-reference/preliminary-knowledge/environment),
[direct payment endpoint](https://docs.fapshi.com/en/api-reference/endpoint/direct-pay),
[payment status endpoint](https://docs.fapshi.com/en/api-reference/endpoint/payment-status),
[transaction lookup by user ID](https://docs.fapshi.com/en/api-reference/endpoint/transaction-by-user),
and [webhook guide](https://docs.fapshi.com/en/api-reference/endpoint/webhook)
for current provider details. Each payment attempt sends a unique provider
`userId`; if initiation times out, the worker looks up that attempt before
letting the customer retry. Fapshi direct-pay does not deduplicate repeated
requests, so the lookup is required to avoid sending duplicate prompts.

The Payments and Audit log pages can filter the latest 100 development records
by status/actor and date, then export the currently matching records as CSV.
Payment exports include only the last two phone-number digits.

### Subscription expiry

A Worker Cron Trigger runs hourly and marks active subscriptions expired when
their recorded `expires_at` time has passed. For each expiry it records an
audit event and queues a router revocation command. A grant that is still
pending when its subscription expires is failed instead of being granted;
already claimed grants are followed by the queued revocation. These commands
remain queued until a router is connected and configured. This lifecycle
updates development records but does not itself enable or change Wi-Fi access.

### Cash vouchers

The owner can create an unused voucher for an active plan after recording a
cash payment, add an optional tenant/room note, search/filter the latest 100
vouchers by status and date, export the filtered list as CSV, and cancel an
unused voucher. Voucher exports contain plan, amount, note, status, and
timestamps, but never voucher codes. Codes are generated with a cryptographic
random source, shown only in the creation response, and stored as keyed hashes;
they cannot be recovered from the dashboard later. Voucher history snapshots
the plan name, duration, and price, so creating a voucher locks that plan's
name and duration while still allowing its price/description/availability to
change for future use.

Voucher redemption is out of scope because it adds complexity to checkout and
payment handling. Creating or recording a voucher does not create a
subscription or grant network access. Do not describe these codes as
redeemable. Tenants continue to purchase subscriptions through the existing
Mobile Money checkout.


## Customer accounts foundation (migrations 0008–0013)

The customer-account foundation introduces a separate customer identity model alongside the existing development checkout. It adds unique username sign-in, optional email, password-hashed accounts, hashed opaque session tokens, HttpOnly session cookies, login throttling, and account audit events. Existing email-based accounts keep their email login; new customers can sign in with their username or email. Sign-in is available at `/account.html`; account creation is on `/create-account.html`.

Selecting a bundle sends signed-out customers to account sign-in while preserving the selected bundle and any router-supplied device address. New customers can create an account from the sign-in link; after registration, the site signs them in and returns them to checkout. At checkout, customers choose a separate Wi-Fi username and password for that device; the page checks the account's subscriptions for the supplied device address and explains when the new seat will start. The password hash is held with the pending order and becomes a `subscription_wifi_credentials` record only after payment is confirmed; pending or failed payments do not create usable access. Failed or expired payment attempts can be retried on the same pending order. A payment request whose initiation result is uncertain remains pending and must be checked before another request can be started, avoiding duplicate provider requests. The account page lists purchase and payment status history with check/retry actions, and lists each subscription by device with its state and start/expiry times. Each paid subscription has its own Wi-Fi credential and expiry. A customer's subscriptions for different devices can be active at the same time. A renewal from the same device starts after its current paid period ends, while a new device's subscription starts when payment is confirmed. Customers can change that subscription's Wi-Fi password after confirming their current FastConnect password. Family access continues to use separately provisioned records in `customer_wifi_credentials`. Password changes are rate-limited and audited without recording the password. Because router authorization is not connected, changing a saved Wi-Fi password does not disconnect an existing router session. The captive Wi-Fi login screen is at `/wifi-login.html`, but credential verification and router authorization are not connected. An active website session or stored Wi-Fi credential alone never grants Wi-Fi access.

Admin-provisioned family members receive only a named Wi-Fi login; the admin
does not create a FastConnect website account for them. Each non-expiring
family login has an independently generated five-character username and
password. The alphabet contains uppercase letters, lowercase letters, and
digits, excluding visually ambiguous `I`, `O`, `l`, `o`, `0`, and `1`.
Passwords are hashed, displayed only in the creation response, and never
written to audit logs. Family members can be revoked from the Household access
page. Guest Wi-Fi usernames and passwords use the same five-character format.
This does not activate router access.

The migrations establish tables for household memberships, household Wi-Fi credentials, access entitlements, guest passes, network-session tracking, customer Wi-Fi credentials, and expiring guest Wi-Fi credentials. Household account linking, email verification/recovery, paid-order ownership, direct household Wi-Fi issuance, and direct guest credential issuance are implemented. New family members do not get website accounts. Guests also do not need FastConnect accounts: an administrator creates and shares separate guest Wi-Fi credentials with a 1–5 day expiry. Guest-pass code redemption is intentionally out of scope; the guest-pass table is not an active product flow. Live router session transfer still needs implementation and integration tests. Existing orders and subscriptions are retained; their `customer_id` columns are nullable so historical records are not assigned invented owners.

A successful customer website login revokes the account's prior website session, so signing in on another device signs out the previous browser. This does not disconnect a Wi-Fi session. The database permits one active network session per paid subscription credential, allowing separate subscriptions on the same customer account to be active concurrently. Household Wi-Fi credentials are independent of customer accounts; one-session enforcement for them still belongs in the router integration. These indexes are safety guards, not a substitute for router-side enforcement. The requested one-device-per-subscription and no-hotspot rules still require router-side enforcement. The MikroTik adapter must disconnect the old session for the same credential and confirm the result before a replacement session is considered active.

Apply the migration to a disposable local database first, then run:

```sh
npm test
```

Do not treat database entitlements as live Wi-Fi access until router authorization and session transfer are integrated and tested. Configure email delivery and review privacy/account-recovery operations before production use.


### Administrator-managed household access

The admin portal's `/admin/households.html` page uses these endpoints:

- `GET /api/admin/customers`: list customer account records without password hashes.
- `GET /api/admin/households`: list households and active/pending membership counts.
- `POST /api/admin/households`: create a household for an existing customer; the owner membership is approved immediately.
- `POST /api/admin/households/:id/members`: add an existing customer as a pending family member.
- `GET /api/admin/households/:id/wifi-members`: list named household Wi-Fi logins without exposing password hashes or passwords.
- `POST /api/admin/households/:id/wifi-members`: create a named, non-expiring Wi-Fi login for a family member without creating a customer or website account. The five-character username and password are returned once; only the password hash is stored.
- `POST /api/admin/household-wifi-credentials/:id/revoke`: revoke a family Wi-Fi login. Any current router session cannot be disconnected until router integration is connected.
- `POST /api/admin/customers/:id/reset-password`: issue a new one-time password for an active account and revoke its website sessions. This is the recovery route for accounts without email.
- `POST /api/admin/customers/:id/wifi-credentials`: create or rotate separate Wi-Fi credentials for an active customer. The new password is returned only once and does not change the customer's website password.
- `GET /api/admin/households/:id/guest-wifi-credentials`: list guest Wi-Fi logins without exposing password hashes or passwords.
- `POST /api/admin/households/:id/guest-wifi-credentials`: issue a generated, individual guest Wi-Fi username and password for 1–5 days. Guests do not need FastConnect website accounts; the password is returned only once and stored as a hash.
- `POST /api/admin/guest-wifi-credentials/:id/revoke`: revoke an unexpired guest login. The record is marked revoked, but any existing router session cannot be disconnected until router integration is connected.
- `GET /api/admin/household-memberships`: review membership status and each member's Wi-Fi username.
- `POST /api/admin/household-memberships/:id/approve`: approve a pending member and create a non-expiring household entitlement; if the member has no Wi-Fi credentials, separate credentials are created and returned once.
- `POST /api/admin/household-memberships/:id/revoke`: revoke a family member's membership and household entitlement. The household owner's membership cannot be removed.

Every mutating admin endpoint checks the signed administrator session and request origin. Membership and guest-credential changes are recorded in the account audit log without recording passwords. Guest credentials expire automatically in the portal's records after their selected 1–5 day period; administrators can revoke them earlier. Temporary passwords are not stored in plaintext; copy them from the creation/reset response and share them privately. Household entitlements do not expire and are separate from paid subscriptions, whose plan durations remain unchanged. These records do not yet drive live router access; MikroTik enforcement and reconciliation must be completed before household or guest Wi-Fi access is operational.
