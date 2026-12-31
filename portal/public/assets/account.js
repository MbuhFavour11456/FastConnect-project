const accountApi = async (path, options = {}) => {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
  });

  let payload = {};
  try {
    payload = response.status === 204 ? {} : await response.json();
  } catch {
    throw new Error("The server returned an unreadable response.");
  }
  if (!response.ok) {
    throw new Error(payload.error || "The request could not be completed.");
  }
  return payload;
};

const showMessage = (element, message, state = "") => {
  element.textContent = message;
  if (state) element.dataset.state = state;
  else delete element.dataset.state;
};

const loginForm = document.querySelector("#login-form");
const registerForm = document.querySelector("#register-form");
const currentPanel = document.querySelector("#account-current");
const formsPanel = document.querySelector("#account-forms");
const firstLoginPasswordPanel = document.querySelector("#first-login-password-panel");
const createAccountLink = document.querySelector("#create-account-link");
const signInLink = document.querySelector("#sign-in-link");
const queryParams = new URLSearchParams(window.location.search);

function getSafeNextPath() {
  const requestedPath = queryParams.get("next");
  if (!requestedPath || !requestedPath.startsWith("/") || requestedPath.startsWith("//") || requestedPath.includes("\\")) {
    return null;
  }

  const destination = new URL(requestedPath, window.location.origin);
  if (
    destination.origin !== window.location.origin ||
    !["/checkout", "/checkout.html"].includes(destination.pathname)
  ) {
    return null;
  }

  return `${destination.pathname}${destination.search}${destination.hash}`;
}

function withNextPath(path) {
  const nextPath = getSafeNextPath();
  return nextPath ? `${path}?next=${encodeURIComponent(nextPath)}` : path;
}

if (createAccountLink) createAccountLink.href = withNextPath("/create-account.html");
if (signInLink) signInLink.href = withNextPath("/account.html");

const formatSubscriptionDate = (value) => {
  if (!value) return "Not started";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Douala",
  }).format(date);
};

async function loadAccountAccess() {
  const message = document.querySelector("#access-message");
  const details = document.querySelector("#access-details");
  const renewLink = document.querySelector("#renew-plan-link");
  if (!message || !details || !renewLink) return;

  try {
    const result = await accountApi("/api/account/access");
    if (result.canReconnect) {
      showMessage(message, result.message, "success");
      details.textContent = result.access?.expiresAt
        ? `Access expires: ${formatSubscriptionDate(result.access.expiresAt)}.`
        : "Your approved access has no scheduled expiry.";
      renewLink.hidden = true;
    } else if (result.expiredAccess) {
      showMessage(message, result.message);
      details.textContent = `Expired on ${formatSubscriptionDate(result.expiredAccess.expiresAt)}. Choose a new bundle to restore access.`;
      renewLink.hidden = false;
      renewLink.href = "index.html";
    } else {
      showMessage(message, result.message);
      details.textContent = "Once you choose and pay for a plan, its active period will be linked to your account.";
      renewLink.hidden = false;
      renewLink.href = "index.html";
    }
    if (result.routerConnected === false && result.canReconnect) {
      details.textContent += " Wi-Fi connection is unavailable on this network right now.";
    }
  } catch (error) {
    showMessage(message, error.message, "error");
  }
}

async function loadCustomerSubscriptions() {
  const container = document.querySelector("#customer-subscriptions");
  const message = document.querySelector("#subscriptions-message");
  if (!container || !message) return;

  try {
    const result = await accountApi("/api/account/subscriptions");
    container.replaceChildren();
    if (result.subscriptions.length === 0) {
      showMessage(message, "You do not have any subscriptions on this account yet.");
      return;
    }

    const table = document.createElement("table");
    const head = document.createElement("thead");
    const headerRow = document.createElement("tr");
    for (const label of ["Device", "Plan", "Status", "Wi-Fi username", "Subscription period", "Order"]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      headerRow.append(cell);
    }
    head.append(headerRow);
    const body = document.createElement("tbody");
    for (const subscription of result.subscriptions) {
      const row = document.createElement("tr");
      const macSuffix = subscription.macAddress?.slice(-5);
      const deviceLabel = subscription.deviceName || (macSuffix ? `Device ending in ${macSuffix}` : "Device details unavailable");
      const statusLabel = subscription.status === "scheduled"
        ? "Scheduled"
        : subscription.status === "expired"
          ? "Expired"
          : subscription.status === "active"
            ? "Active"
            : subscription.status;
      const values = [
        deviceLabel,
        `${subscription.plan.name} (${subscription.plan.days} days)`,
        statusLabel,
        subscription.wifiUsername || "Not available",
        `${formatSubscriptionDate(subscription.startedAt)} – ${formatSubscriptionDate(subscription.expiresAt)}`,
        subscription.orderReference,
      ];
      for (const value of values) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      body.append(row);
    }
    table.append(head, body);
    container.append(table);
    showMessage(message, "");
  } catch (error) {
    showMessage(message, error.message, "error");
  }
}

function paymentStateLabel(status) {
  const labels = {
    not_started: "Not started",
    pending: "Awaiting confirmation",
    successful: "Paid",
    failed: "Failed",
    expired: "Expired",
    amount_mismatch: "Needs review",
  };
  return labels[status] || status.replaceAll("_", " ");
}

async function loadCustomerOrders(notice = "") {
  const container = document.querySelector("#customer-orders");
  const message = document.querySelector("#orders-message");
  if (!container || !message) return;

  try {
    const result = await accountApi("/api/account/orders");
    container.replaceChildren();
    if (result.orders.length === 0) {
      showMessage(message, notice || "You have not made a purchase yet.");
      return;
    }

    const table = document.createElement("table");
    const head = document.createElement("thead");
    const headerRow = document.createElement("tr");
    for (const label of ["Date", "Device", "Bundle", "Amount", "Payment", "Subscription", "Order", "Next step"]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      headerRow.append(cell);
    }
    head.append(headerRow);
    const body = document.createElement("tbody");

    for (const order of result.orders) {
      const row = document.createElement("tr");
      const device = order.deviceName || (order.deviceSuffix
        ? `Device ending in ${order.deviceSuffix}`
        : "Device details unavailable");
      const startsAt = order.subscriptionStartedAt
        ? `${new Date(order.subscriptionStartedAt) > new Date() ? "Starts" : "Started"} ${formatSubscriptionDate(order.subscriptionStartedAt)}`
        : "Not active";
      const subscriptionPeriod = order.subscriptionExpiresAt
        ? `${startsAt} · expires ${formatSubscriptionDate(order.subscriptionExpiresAt)}`
        : "Not active";
      const paymentText = order.paymentAttempts > 1
        ? `${paymentStateLabel(order.paymentStatus)} · ${order.paymentAttempts} attempts`
        : paymentStateLabel(order.paymentStatus);
      const values = [
        formatSubscriptionDate(order.orderedAt),
        device,
        `${order.plan.name} (${order.plan.days} days)`,
        `${new Intl.NumberFormat("en-US").format(order.amountXaf)} XAF`,
        paymentText,
        subscriptionPeriod,
        order.reference,
      ];
      for (const value of values) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }

      const actionCell = document.createElement("td");
      const canStartOrRetry = order.orderStatus === "pending" &&
        ["not_started", "failed", "expired"].includes(order.paymentStatus);
      const canCheck = order.orderStatus === "pending" && order.paymentStatus === "pending";
      if (canStartOrRetry || canCheck) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button secondary";
        button.textContent = canCheck
          ? "Check payment"
          : order.paymentStatus === "not_started"
            ? "Start payment"
            : "Retry payment";
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            const response = canCheck
              ? await accountApi(`/api/orders/${encodeURIComponent(order.reference)}/payment`)
              : await accountApi(`/api/orders/${encodeURIComponent(order.reference)}/payment`, {
                  method: "POST",
                  body: JSON.stringify({}),
                });
            await loadCustomerOrders(
              response.paymentStatus === "pending"
                ? canCheck
                  ? "Payment is still awaiting confirmation. Check again after responding to the payment prompt."
                  : response.message || "Payment request sent. Complete the prompt on your phone, then check again."
                : `Payment status: ${paymentStateLabel(response.paymentStatus || "not_started")}.`,
            );
          } catch (error) {
            showMessage(message, error.message, "error");
            button.disabled = false;
          }
        });
        actionCell.append(button);
      } else if (order.paymentStatus === "amount_mismatch") {
        actionCell.textContent = "Contact the administrator";
      } else {
        actionCell.textContent = "—";
      }
      row.append(actionCell);
      body.append(row);
    }

    table.append(head, body);
    container.append(table);
    showMessage(message, notice);
  } catch (error) {
    showMessage(message, error.message, "error");
  }
}

async function loadCustomerWifiCredentials() {
  const note = document.querySelector("#wifi-credentials-note");
  const form = document.querySelector("#wifi-credentials-form");
  const picker = document.querySelector("#wifi-credential-picker");
  if (!note || !form || !picker) return;

  try {
    const result = await accountApi("/api/account/wifi-credentials");
    picker.replaceChildren();
    if (!result.configured || result.credentials.length === 0) {
      note.textContent = "Choose Wi-Fi sign-in details during checkout or ask the administrator to provision family access.";
      form.hidden = true;
      return;
    }

    for (const credential of result.credentials) {
      const option = document.createElement("option");
      option.value = credential.id;
      option.dataset.username = credential.username;
      option.textContent = credential.label || `${credential.planName} · expires ${formatSubscriptionDate(credential.expiresAt)}`;
      picker.append(option);
    }
    const updateNote = () => {
      const username = picker.selectedOptions[0]?.dataset.username;
      note.textContent = username
        ? `Wi-Fi username: ${username}. The password is stored securely and cannot be displayed. Changing it will not disconnect an existing network session until router integration is connected.`
        : "Select the Wi-Fi credential you want to update.";
    };
    picker.onchange = updateNote;
    updateNote();
    form.hidden = false;
  } catch (error) {
    note.textContent = error.message;
    form.hidden = true;
  }
}

const wifiCredentialsForm = document.querySelector("#wifi-credentials-form");
if (wifiCredentialsForm) wifiCredentialsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const message = document.querySelector("#wifi-credentials-message");
  const values = new FormData(form);
  if (values.get("password") !== values.get("confirmPassword")) {
    showMessage(message, "The new Wi-Fi passwords do not match.", "error");
    return;
  }

  submit.disabled = true;
  showMessage(message, "Updating your Wi-Fi password…");
  try {
    const result = await accountApi("/api/account/wifi-credentials", {
      method: "POST",
      body: JSON.stringify({
        credentialId: values.get("credentialId"),
        currentPassword: values.get("currentPassword"),
        password: values.get("password"),
      }),
    });
    form.querySelectorAll('input[type="password"]').forEach((input) => {
      input.value = "";
    });
    showMessage(message, result.message, "success");
  } catch (error) {
    showMessage(message, error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

function renderCustomer(customer) {
  if (customer.mustChangePassword) {
    if (!firstLoginPasswordPanel) {
      window.location.replace(withNextPath("/account.html"));
      return;
    }
    firstLoginPasswordPanel.hidden = false;
    currentPanel.hidden = true;
    formsPanel.hidden = true;
    return;
  }

  if (firstLoginPasswordPanel) firstLoginPasswordPanel.hidden = true;
  const nextPath = getSafeNextPath();
  if (nextPath) {
    window.location.replace(nextPath);
    return;
  }
  if (registerForm) {
    window.location.replace("/account.html");
    return;
  }
  if (!currentPanel || !formsPanel) {
    return;
  }
  document.querySelector("#account-name").textContent = customer.fullName;
  document.querySelector("#account-username").textContent = `Username: ${customer.username}`;
  document.querySelector("#account-email").textContent = customer.email
    ? `Email: ${customer.email}`
    : "No email address is linked to this account.";
  currentPanel.hidden = false;
  formsPanel.hidden = true;
  loadCustomerSubscriptions();
  loadCustomerOrders();
  loadAccountAccess();
  loadCustomerWifiCredentials();
}

async function loadAccountSession() {
  try {
    const result = await accountApi("/api/account/session");
    if (result.authenticated) renderCustomer(result.customer);
  } catch (error) {
    const message = document.querySelector("#login-message");
    if (message) showMessage(message, `Could not check your existing sign-in: ${error.message}`, "error");
  }
}

if (loginForm) {
  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = loginForm.querySelector('button[type="submit"]');
    const message = document.querySelector("#login-message");
    submit.disabled = true;
    showMessage(message, "Signing in…");

    try {
      const form = new FormData(loginForm);
      const result = await accountApi("/api/account/login", {
        method: "POST",
        body: JSON.stringify({
          login: form.get("login"),
          password: form.get("password"),
        }),
      });
      renderCustomer(result.customer);
      loginForm.reset();
    } catch (error) {
      showMessage(message, error.message, "error");
    } finally {
      submit.disabled = false;
    }
  });
}

if (registerForm) {
  registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = registerForm.querySelector('button[type="submit"]');
    const message = document.querySelector("#register-message");
    submit.disabled = true;
    showMessage(message, "Creating your account…");

    try {
      const form = new FormData(registerForm);
      const credentials = {
        username: form.get("username"),
        password: form.get("password"),
      };
      await accountApi("/api/account/register", {
        method: "POST",
        body: JSON.stringify({
          fullName: form.get("fullName"),
          username: credentials.username,
          email: form.get("email"),
          phoneNumber: form.get("phoneNumber"),
          password: credentials.password,
        }),
      });

      try {
        await accountApi("/api/account/login", {
          method: "POST",
          body: JSON.stringify({
            login: credentials.username,
            password: credentials.password,
          }),
        });
      } catch (error) {
        showMessage(
          message,
          `Your account was created, but sign-in could not finish: ${error.message} Use the sign-in link below.`,
          "error",
        );
        return;
      }

      registerForm.reset();
      showMessage(message, "Account created. Continuing…", "success");
      window.location.replace(getSafeNextPath() || "/account.html");
    } catch (error) {
      showMessage(message, error.message, "error");
    } finally {
      submit.disabled = false;
    }
  });
}

const firstLoginPasswordForm = document.querySelector("#first-login-password-form");
if (firstLoginPasswordForm) firstLoginPasswordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const submit = formElement.querySelector('button[type="submit"]');
  const message = document.querySelector("#first-login-password-message");
  const form = new FormData(formElement);
  if (form.get("password") !== form.get("confirmPassword")) {
    showMessage(message, "The passwords do not match.", "error");
    return;
  }

  submit.disabled = true;
  showMessage(message, "Saving your password…");
  try {
    await accountApi("/api/account/password/change-initial", {
      method: "POST",
      body: JSON.stringify({ password: form.get("password") }),
    });
    formElement.reset();
    const result = await accountApi("/api/account/session");
    if (result.authenticated) renderCustomer(result.customer);
  } catch (error) {
    showMessage(message, error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

const accountLogoutButton = document.querySelector("#account-logout");
if (accountLogoutButton) accountLogoutButton.addEventListener("click", async () => {
  const button = accountLogoutButton;
  button.disabled = true;
  try {
    await accountApi("/api/account/logout", { method: "POST" });
    currentPanel.hidden = true;
    formsPanel.hidden = false;
  } catch (error) {
    window.alert(error.message);
  } finally {
    button.disabled = false;
  }
});


const forgotPasswordToggle = document.querySelector("#forgot-password-toggle");
const forgotPasswordForm = document.querySelector("#forgot-password-form");
const passwordResetForm = document.querySelector("#password-reset-form");

async function handleEmailLink() {
  const verificationToken = queryParams.get("verifyEmail");
  const resetToken = queryParams.get("resetPassword");
  const verificationPanel = document.querySelector("#email-verification-panel");
  const verificationMessage = document.querySelector("#email-verification-message");
  const resetPanel = document.querySelector("#password-reset-panel");

  if (verificationToken && verificationPanel && verificationMessage) {
    verificationPanel.hidden = false;
    try {
      const result = await accountApi("/api/account/verify-email", {
        method: "POST",
        body: JSON.stringify({ token: verificationToken }),
      });
      showMessage(verificationMessage, result.message, "success");
    } catch (error) {
      showMessage(verificationMessage, error.message, "error");
    }
  }

  if (resetToken && resetPanel && passwordResetForm) {
    resetPanel.hidden = false;
    passwordResetForm.dataset.token = resetToken;
    document.querySelector("#account-forms").hidden = true;
    document.querySelector("#account-current").hidden = true;
  }
}

if (forgotPasswordToggle && forgotPasswordForm) {
  forgotPasswordToggle.addEventListener("click", () => {
    forgotPasswordForm.hidden = !forgotPasswordForm.hidden;
  });
}

if (forgotPasswordForm) forgotPasswordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#forgot-password-message");
  const submit = forgotPasswordForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  showMessage(message, "Requesting a reset link…");
  try {
    const form = new FormData(forgotPasswordForm);
    const result = await accountApi("/api/account/password-reset/request", {
      method: "POST",
      body: JSON.stringify({ email: form.get("email") }),
    });
    showMessage(message, result.message, "success");
    forgotPasswordForm.reset();
  } catch (error) {
    showMessage(message, error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

if (passwordResetForm) passwordResetForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#password-reset-message");
  const submit = passwordResetForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  showMessage(message, "Updating your password…");
  try {
    const form = new FormData(passwordResetForm);
    await accountApi("/api/account/password-reset/confirm", {
      method: "POST",
      body: JSON.stringify({
        token: passwordResetForm.dataset.token,
        password: form.get("password"),
      }),
    });
    passwordResetForm.reset();
    showMessage(message, "Your password has been reset. Please sign in again.", "success");
    passwordResetForm.hidden = true;
    document.querySelector("#account-forms").hidden = false;
  } catch (error) {
    showMessage(message, error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

handleEmailLink();
loadAccountSession();
