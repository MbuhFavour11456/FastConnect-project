import { getCurrentCustomer } from "./customer-auth.js";

const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

export async function handleAccountAccessRequest(request, db) {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const customer = await getCurrentCustomer(request, db);
  if (!customer) {
    return jsonResponse({ error: "Sign in to check your Wi-Fi access." }, 401);
  }
  if (customer.mustChangePassword) {
    return jsonResponse({ error: "Change your temporary password before checking Wi-Fi access." }, 403);
  }

  const now = new Date().toISOString();
  const subscription = await db.prepare(
    `SELECT subscriptions.id, subscriptions.status, subscriptions.expires_at,
            plans.name AS plan_name
     FROM subscriptions
     JOIN plans ON plans.id = subscriptions.plan_id
     WHERE subscriptions.customer_id = ?
       AND subscriptions.status = 'active'
       AND subscriptions.started_at <= ?
       AND (subscriptions.expires_at IS NULL OR subscriptions.expires_at > ?)
     ORDER BY subscriptions.expires_at DESC
     LIMIT 1`,
  ).bind(customer.id, now, now).first();

  const entitlement = await db.prepare(
    `SELECT entitlement_type, expires_at
     FROM access_entitlements
     WHERE customer_id = ?
       AND status = 'active'
       AND starts_at <= ?
       AND (expires_at IS NULL OR expires_at > ?)
     ORDER BY created_at DESC
     LIMIT 1`,
  ).bind(customer.id, now, now).first();

  const hasActiveAccess = Boolean(subscription || entitlement);
  const expiredSubscription = hasActiveAccess
    ? null
    : await db.prepare(
        `SELECT plans.name AS plan_name, subscriptions.expires_at
         FROM subscriptions
         JOIN plans ON plans.id = subscriptions.plan_id
         WHERE subscriptions.customer_id = ?
           AND subscriptions.status IN ('active', 'expired')
           AND subscriptions.expires_at IS NOT NULL
           AND subscriptions.expires_at <= ?
           AND subscriptions.started_at <= ?
         ORDER BY subscriptions.expires_at DESC
         LIMIT 1`,
      ).bind(customer.id, now, now).first();

  return jsonResponse({
    authenticated: true,
    canReconnect: hasActiveAccess,
    access: subscription
      ? {
          type: "subscription",
          planName: subscription.plan_name,
          expiresAt: subscription.expires_at,
        }
      : entitlement
        ? {
            type: entitlement.entitlement_type,
            expiresAt: entitlement.expires_at,
          }
        : null,
    expiredAccess: expiredSubscription
      ? {
          type: "subscription",
          planName: expiredSubscription.plan_name,
          expiresAt: expiredSubscription.expires_at,
        }
      : null,
    message: hasActiveAccess
      ? "Your account has active access. Reconnection does not require another purchase."
      : expiredSubscription
        ? `Your ${expiredSubscription.plan_name} bundle expired. Choose a new plan to reconnect.`
        : "No active access was found. Choose a plan to continue.",
    routerConnected: false,
  });
}
