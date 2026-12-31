async function householdRequest(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const responseText = await response.text();
  let payload = {};
  if (responseText) {
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new Error("The request returned an unexpected response (HTTP " + response.status + ").");
    }
  }
  if (!response.ok) {
    throw new Error(payload.error || "The request failed (HTTP " + response.status + ").");
  }
  return payload;
}

const setHouseholdMessage = (element, message, state = "") => {
  element.textContent = message;
  element.hidden = !message;
  if (state) element.dataset.state = state;
  else delete element.dataset.state;
};

const adminMessage = document.querySelector("#admin-message");
let selectedHouseholdId = "";

function cell(text, className = "") {
  const element = document.createElement("td");
  element.textContent = text ?? "—";
  if (className) element.className = className;
  return element;
}

function emptyRow(body, columns, message) {
  const row = document.createElement("tr");
  const item = document.createElement("td");
  item.colSpan = columns;
  item.className = "muted";
  item.textContent = message;
  row.append(item);
  body.replaceChildren(row);
}

function formatDate(value, includeTime = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    ...(includeTime ? { timeStyle: "short" } : {}),
    timeZone: "Africa/Douala",
  }).format(date);
}

function showCredentials(credentials) {
  document.querySelector("#provisioned-wifi-username").textContent = credentials.wifiUsername || "";
  document.querySelector("#provisioned-wifi-password").textContent = credentials.wifiPassword || "";
  document.querySelector("#provisioned-credentials").hidden =
    !credentials.wifiUsername || !credentials.wifiPassword;
}

function hideCredentials() {
  document.querySelector("#provisioned-wifi-username").textContent = "";
  document.querySelector("#provisioned-wifi-password").textContent = "";
  document.querySelector("#provisioned-credentials").hidden = true;
}

function showGuestCredentials(credential) {
  document.querySelector("#guest-issued-name").textContent = credential.guestName;
  document.querySelector("#guest-issued-username").textContent = credential.username;
  document.querySelector("#guest-issued-password").textContent = credential.password;
  document.querySelector("#guest-issued-expiry").textContent = formatDate(credential.expiresAt, true);
  document.querySelector("#guest-issued-credentials").hidden = false;
}

function hideGuestCredentials() {
  for (const selector of [
    "#guest-issued-name",
    "#guest-issued-username",
    "#guest-issued-password",
    "#guest-issued-expiry",
  ]) {
    document.querySelector(selector).textContent = "";
  }
  document.querySelector("#guest-issued-credentials").hidden = true;
}

async function loadFamilyWifiCredentials() {
  const body = document.querySelector("#wifi-member-list");
  const path = "/api/admin/households/" + encodeURIComponent(selectedHouseholdId) + "/wifi-members";
  const { members } = await householdRequest(path);
  body.replaceChildren();
  for (const member of members) {
    const row = document.createElement("tr");
    row.append(
      cell(member.name),
      cell(member.username),
      cell(member.status),
      cell(formatDate(member.createdAt)),
    );
    const actionCell = document.createElement("td");
    if (member.status === "active") {
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "button secondary small";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", () => revokeFamilyWifiCredential(member.id));
      actionCell.append(revoke);
    } else {
      actionCell.textContent = "—";
    }
    row.append(actionCell);
    body.append(row);
  }
  if (!members.length) emptyRow(body, 5, "No family Wi-Fi logins have been created.");
}

async function loadGuestCredentials() {
  const body = document.querySelector("#guest-credential-list");
  const path = "/api/admin/households/" + encodeURIComponent(selectedHouseholdId) + "/guest-wifi-credentials";
  const { credentials } = await householdRequest(path);
  body.replaceChildren();
  for (const credential of credentials) {
    const row = document.createElement("tr");
    row.append(
      cell(credential.guestName),
      cell(credential.username),
      cell(credential.status),
      cell(formatDate(credential.expiresAt, true)),
    );
    const actionCell = document.createElement("td");
    if (credential.status === "active") {
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "button secondary small";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", () => revokeGuestCredential(credential.id));
      actionCell.append(revoke);
    } else {
      actionCell.textContent = "—";
    }
    row.append(actionCell);
    body.append(row);
  }
  if (!credentials.length) emptyRow(body, 5, "No guest Wi-Fi logins have been created.");
}

async function loadHouseholds() {
  const [householdData, sessionData] = await Promise.all([
    householdRequest("/api/admin/households"),
    householdRequest("/api/admin/session"),
  ]);
  if (!sessionData.authenticated) {
    window.location.replace("/admin/login.html");
    return;
  }
  document.querySelector("#admin-name").textContent = sessionData.admin.fullName;

  const activeHouseholds = householdData.households.filter((household) => household.status === "active");
  const setupSection = document.querySelector("#family-setup");
  const workspace = document.querySelector("#family-workspace");
  if (!activeHouseholds.length) {
    selectedHouseholdId = "";
    setupSection.hidden = false;
    workspace.hidden = true;
    return;
  }
  setupSection.hidden = true;
  workspace.hidden = false;

  const householdSelect = document.querySelector("#household-select");
  const picker = document.querySelector("#household-picker-wrap");
  const previousSelection = selectedHouseholdId;
  householdSelect.replaceChildren();
  for (const household of activeHouseholds) {
    householdSelect.add(new Option(household.name, household.id));
  }
  selectedHouseholdId = activeHouseholds.some((household) => household.id === previousSelection)
    ? previousSelection
    : activeHouseholds[0].id;
  householdSelect.value = selectedHouseholdId;
  picker.hidden = activeHouseholds.length < 2;

  const household = activeHouseholds.find((item) => item.id === selectedHouseholdId);
  document.querySelector("#family-name").textContent = household.name;
  document.querySelector("#family-owner").textContent =
    "Owner: " + (household.owner.name || household.owner.username);
  const memberCount = Number(household.activeMembers) || 0;
  document.querySelector("#family-counts").textContent =
    memberCount + " active family Wi-Fi " + (memberCount === 1 ? "login" : "logins");

  await Promise.all([loadFamilyWifiCredentials(), loadGuestCredentials()]);
}

async function revokeFamilyWifiCredential(credentialId) {
  if (!window.confirm("Revoke this family Wi-Fi login? Any current connection can only be disconnected after router integration.")) return;
  hideCredentials();
  try {
    const path = "/api/admin/household-wifi-credentials/" + encodeURIComponent(credentialId) + "/revoke";
    const result = await householdRequest(path, { method: "POST" });
    setHouseholdMessage(adminMessage, result.message, "success");
    await loadHouseholds();
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  }
}

document.querySelector("#household-select").addEventListener("change", async (event) => {
  selectedHouseholdId = event.currentTarget.value;
  hideCredentials();
  hideGuestCredentials();
  try {
    await loadHouseholds();
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  }
});

document.querySelector("#household-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form).entries());
  submit.disabled = true;
  setHouseholdMessage(adminMessage, "Creating your family space…");
  try {
    const result = await householdRequest("/api/admin/households", {
      method: "POST",
      body: JSON.stringify(values),
    });
    form.reset();
    setHouseholdMessage(adminMessage, result.household.name + " is ready. Add your first family Wi-Fi login below.", "success");
    await loadHouseholds();
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#provision-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form).entries());
  hideCredentials();
  submit.disabled = true;
  setHouseholdMessage(adminMessage, "Creating the family Wi-Fi login…");
  try {
    const path = "/api/admin/households/" + encodeURIComponent(selectedHouseholdId) + "/wifi-members";
    const result = await householdRequest(path, {
      method: "POST",
      body: JSON.stringify(values),
    });
    showCredentials(result.credentials);
    form.reset();
    setHouseholdMessage(adminMessage, result.message, "success");
    await loadHouseholds();
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#household-refresh").addEventListener("click", async () => {
  try {
    await loadHouseholds();
    setHouseholdMessage(adminMessage, "Family details refreshed.", "success");
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  }
});

async function revokeGuestCredential(credentialId) {
  if (!window.confirm("Revoke this guest Wi-Fi login? Any current connection can only be disconnected after router integration.")) return;
  hideGuestCredentials();
  try {
    const path = "/api/admin/guest-wifi-credentials/" + encodeURIComponent(credentialId) + "/revoke";
    const result = await householdRequest(path, { method: "POST" });
    setHouseholdMessage(adminMessage, result.message, "success");
    await loadGuestCredentials();
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  }
}

document.querySelector("#guest-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form).entries());
  hideGuestCredentials();
  submit.disabled = true;
  setHouseholdMessage(adminMessage, "Creating guest Wi-Fi credentials…");
  try {
    const path = "/api/admin/households/" + encodeURIComponent(selectedHouseholdId) + "/guest-wifi-credentials";
    const result = await householdRequest(path, {
      method: "POST",
      body: JSON.stringify(values),
    });
    showGuestCredentials(result.credential);
    form.reset();
    setHouseholdMessage(adminMessage, result.message, "success");
    await loadGuestCredentials();
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#admin-logout").addEventListener("click", async () => {
  try {
    await householdRequest("/api/admin/logout", { method: "POST" });
    window.location.replace("/admin/login.html");
  } catch (error) {
    setHouseholdMessage(adminMessage, error.message, "error");
  }
});

loadHouseholds().catch((error) => {
  setHouseholdMessage(adminMessage, error.message, "error");
  if (/sign-in required/i.test(error.message)) window.location.replace("/admin/login.html");
});
