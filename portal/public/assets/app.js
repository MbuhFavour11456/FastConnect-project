const apiRequest = async (path, options = {}) => {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
    cache: 'no-store',
  });
  const payload = response.status === 204 ? null : await response.json();

  if (!response.ok) {
    throw new Error(payload?.error || 'The request could not be completed.');
  }

  return payload;
};

const setMessage = (element, message, state = '') => {
  if (!element) return;
  element.textContent = message;
  if (state) {
    element.dataset.state = state;
  } else {
    delete element.dataset.state;
  }
};

const getDeviceMac = () => {
  const params = new URLSearchParams(window.location.search);
  return (
    params.get('mac') ||
    params.get('mac-address') ||
    params.get('macAddress') ||
    ''
  ).trim();
};

const formatAmount = (amount) =>
  new Intl.NumberFormat('en-US').format(amount);

const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Douala',
  }).format(date);
};

async function loadPlans() {
  const grid = document.querySelector('#plan-grid');
  if (!grid) return;

  const message = document.querySelector('#plans-message');
  try {
    const { plans } = await apiRequest('/api/plans');
    grid.replaceChildren();
    for (const [index, plan] of plans.entries()) {
      const card = document.createElement('article');
      card.className = `plan${index === 1 ? ' featured' : ''}`;
      card.dataset.planCard = plan.id;

      const top = document.createElement('div');
      top.className = 'plan-top';
      const duration = document.createElement('span');
      duration.className = index === 1 ? 'pill mint' : 'pill';
      duration.textContent = `${plan.days} ${plan.days === 1 ? 'day' : 'days'}`;
      const deviceLimit = document.createElement('span');
      deviceLimit.className = 'pill';
      deviceLimit.textContent = 'One device';
      top.append(duration, deviceLimit);

      const price = document.createElement('p');
      price.className = 'price';
      price.append(
        document.createTextNode(`${formatAmount(plan.priceXaf)} `),
        Object.assign(document.createElement('small'), { textContent: 'XAF' }),
      );
      const detail = document.createElement('p');
      detail.className = 'plan-detail';
      detail.textContent = plan.description;
      const link = document.createElement('a');
      link.className = 'button full';
      const checkoutParams = new URLSearchParams({ plan: plan.id });
      const macAddress = getDeviceMac();
      if (macAddress) checkoutParams.set('mac', macAddress);
      const checkoutPath = `/checkout.html?${checkoutParams.toString()}`;
      link.href = `/account.html?next=${encodeURIComponent(checkoutPath)}`;
      link.textContent = `Choose ${plan.days}-day bundle`;
      card.append(top, price, detail, link);
      grid.append(card);
    }
    if (plans.length === 0) {
      setMessage(message, 'There are no plans available right now. Please contact the compound owner.');
    } else {
      setMessage(message, '');
    }
  } catch (error) {
    setMessage(message, `Could not load plans: ${error.message}`, 'error');
  }
}

async function setupCheckout() {
  const form = document.querySelector('#checkout-form');
  if (!form) return;

  const message = document.querySelector('#checkout-message');
  const submit = document.querySelector('#checkout-submit');
  submit.disabled = true;
  const params = new URLSearchParams(window.location.search);
  const requestedPlan = params.get('plan');
  try {
    const account = await apiRequest('/api/account/session');
    if (!account.authenticated || account.customer?.mustChangePassword) {
      const returnPath = `${window.location.pathname}${window.location.search}`;
      window.location.href = `/account.html?next=${encodeURIComponent(returnPath)}`;
      return;
    }
  } catch (error) {
    setMessage(message, `Could not verify your account session: ${error.message}`, 'error');
    submit.disabled = true;
    return;
  }
  const planId =
    requestedPlan === '10'
      ? '10-day'
      : requestedPlan === '30'
        ? '30-day'
        : requestedPlan;
  const deviceStatus = document.querySelector('#device-status');
  const seatGuidance = document.querySelector('#seat-guidance');
  const macAddress = getDeviceMac();
  let planIsAvailable = false;

  if (macAddress) {
    deviceStatus.textContent = 'Connection details received';
    try {
      const { subscriptions } = await apiRequest('/api/account/subscriptions');
      const normalizedMac = macAddress.replace(/[^a-f0-9]/gi, '').toLowerCase();
      const currentSeats = subscriptions
        .filter((subscription) =>
          subscription.macAddress?.replace(/[^a-f0-9]/gi, '').toLowerCase() === normalizedMac &&
          ['active', 'scheduled'].includes(subscription.status) &&
          new Date(subscription.expiresAt).getTime() > Date.now(),
        )
        .sort((a, b) => new Date(b.expiresAt) - new Date(a.expiresAt));

      if (currentSeats.length > 0) {
        seatGuidance.textContent = `This device already has a subscription through ${formatDate(currentSeats[0].expiresAt)}. This purchase will start after that time.`;
      } else {
        seatGuidance.textContent = 'This device has no current paid subscription. Its new seat starts after payment is confirmed and can be used alongside your other devices.';
      }
    } catch {
      seatGuidance.textContent = 'Each device has its own subscription and Wi-Fi sign-in. We could not check this device’s current subscription, so confirm the start time in order status after payment.';
    }
  } else {
    deviceStatus.textContent = 'Open checkout from Wi-Fi sign-in';
    seatGuidance.textContent = 'Open checkout from Wi-Fi sign-in so this purchase can be matched to the right device.';
  }

  if (!planId) {
    setMessage(message, 'Select a plan from the plans page first.', 'error');
    submit.disabled = true;
    return;
  }

  try {
    const { plans } = await apiRequest('/api/plans');
    const plan = plans.find((availablePlan) => availablePlan.id === planId);

    if (!plan) {
      setMessage(message, 'The selected plan is not available.', 'error');
      submit.disabled = true;
      return;
    }

    document.querySelector('#plan-name').textContent = plan.name;
    document.querySelector('#plan-price').textContent =
      `${formatAmount(plan.priceXaf)} XAF`;
    planIsAvailable = true;
  } catch (error) {
    setMessage(message, `Could not load the selected plan: ${error.message}`, 'error');
    submit.disabled = true;
    return;
  }

  submit.disabled = !macAddress;
  if (!macAddress) {
    setMessage(
      message,
      'Open the plans page from Wi-Fi sign-in to continue checkout.',
    );
  }

  document.querySelectorAll('[data-network]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-network]').forEach((option) => {
        const isSelected = option === button;
        option.classList.toggle('selected', isSelected);
        option.setAttribute('aria-pressed', String(isSelected));
      });
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!planIsAvailable || !macAddress || submit.disabled) return;

    const selectedNetwork = document.querySelector(
      '[data-network][aria-pressed="true"]',
    );
    submit.disabled = true;
    setMessage(message, 'Sending your payment request…');

    try {
      const order = await apiRequest('/api/account/orders', {
        method: 'POST',
        body: JSON.stringify({
          planId,
          macAddress,
          phoneNumber: document.querySelector('#phone-number').value,
          paymentNetwork: selectedNetwork.dataset.network,
          wifiUsername: document.querySelector('#wifi-username').value,
          wifiPassword: document.querySelector('#wifi-password').value,
        }),
      });

      const statusLink = document.querySelector('#order-status-link');
      statusLink.href = order.statusUrl;
      statusLink.hidden = false;
      const payment = await apiRequest(
        `/api/orders/${encodeURIComponent(order.order.reference)}/payment`,
        {
          method: 'POST',
          body: JSON.stringify({ macAddress }),
        },
      );
      setMessage(message, payment.message, 'success');
      submit.textContent = 'Payment request sent';
    } catch (error) {
      const statusLink = document.querySelector('#order-status-link');
      if (!statusLink.hidden) {
        setMessage(
          message,
          `The order was created, but the payment request could not be started: ${error.message}`,
          'error',
        );
        submit.textContent = 'Order created';
      } else {
        setMessage(message, error.message, 'error');
        submit.disabled = false;
      }
    }
  });
}

async function setupStatusPage() {
  const form = document.querySelector('#status-form');
  if (!form) return;

  const params = new URLSearchParams(window.location.search);
  const referenceInput = document.querySelector('#order-reference');
  const macInput = document.querySelector('#device-mac');
  const message = document.querySelector('#status-message');
  const resultPanel = document.querySelector('#order-status-result');
  const subscriptionDetails = document.querySelector('#subscription-details');
  referenceInput.value = params.get('reference') || '';
  macInput.value = params.get('mac') || '';
  if (referenceInput.value && macInput.value) {
    macInput.closest('.field').hidden = true;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    resultPanel.hidden = true;
    setMessage(message, 'Looking up your order…');

    try {
      const reference = referenceInput.value.trim();
      const macAddress = macInput.value.trim();
      const query = new URLSearchParams({ mac: macAddress });
      const order = await apiRequest(
        `/api/orders/${encodeURIComponent(reference)}?${query}`,
      );
      let currentOrderStatus = order.orderStatus;
      let paymentStatus = 'Not started';
      if (currentOrderStatus === 'pending') {
        try {
          const payment = await apiRequest(
            `/api/orders/${encodeURIComponent(reference)}/payment?${query}`,
          );
          paymentStatus = payment.paymentStatus || 'Not started';
          currentOrderStatus = payment.orderStatus || currentOrderStatus;
        } catch (error) {
          paymentStatus = `Could not verify: ${error.message}`;
        }
      } else if (currentOrderStatus === 'paid') {
        paymentStatus = 'successful';
      }

      document.querySelector('#order-status-label').textContent =
        `Order: ${currentOrderStatus}`;
      document.querySelector('#order-plan').textContent =
        `${order.plan.name} (${order.plan.days} days)`;
      document.querySelector('#order-amount').textContent =
        `${formatAmount(order.amountXaf)} XAF`;
      document.querySelector('#payment-status').textContent = paymentStatus;
      subscriptionDetails.hidden = !order.subscription;

      if (order.subscription) {
        document.querySelector('#subscription-start').textContent =
          formatDate(order.subscription.startedAt);
        document.querySelector('#subscription-expiry').textContent =
          formatDate(order.subscription.expiresAt);
      }

      resultPanel.hidden = false;
      setMessage(
        message,
        currentOrderStatus === 'paid' && order.subscription?.status === 'scheduled'
          ? `Payment confirmed. This subscription starts at ${formatDate(order.subscription.startedAt)}. Wi-Fi access is not available on this network right now.`
          : currentOrderStatus === 'paid'
            ? 'Payment confirmed. Wi-Fi access is not available on this network right now.'
          : currentOrderStatus === 'pending'
            ? 'Your payment is still being confirmed.'
            : '',
        currentOrderStatus === 'paid' ? 'warning' : '',
      );
    } catch (error) {
      setMessage(message, error.message, 'error');
    }
  });

  if (referenceInput.value && macInput.value) {
    form.requestSubmit();
  }
}

function setupWifiLogin() {
  const form = document.querySelector('#wifi-login-form');
  if (!form) return;

  const message = document.querySelector('#wifi-login-message');
  const buyBundleLink = document.querySelector('#buy-bundle-link');
  const macAddress = getDeviceMac();
  if (macAddress) {
    buyBundleLink.href = `/index.html?${new URLSearchParams({ mac: macAddress })}`;
  }

  form.addEventListener('invalid', (event) => {
    const messageText = event.target.name === 'username'
      ? 'Enter your Wi-Fi username.'
      : 'Enter your Wi-Fi password.';
    setMessage(message, messageText, 'error');
  }, true);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    setMessage(
      message,
      'Wi-Fi sign-in can’t be completed on this network right now. You can still browse bundles.',
      'error',
    );
  });
}

loadPlans();
setupCheckout();
setupStatusPage();
setupWifiLogin();
