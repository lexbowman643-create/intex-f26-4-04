// Small progressive enhancements. Every form still works without JavaScript:
// the server makes the same checks either way.

// Ask before risky actions (deactivate, resets).
document.addEventListener('submit', event => {
  const message = event.target.dataset.confirm;
  if (message && !window.confirm(message)) event.preventDefault();
});

// Show the pillar picker only when "Field staff" is chosen.
for (const form of document.querySelectorAll('[data-role-form]')) {
  const field = form.querySelector('[data-pillar-field]');
  const update = () => {
    const chosen = form.querySelector('select[name="role"]') || form.querySelector('input[name="role"]:checked');
    field.hidden = !chosen || chosen.value !== 'field';
  };
  form.addEventListener('change', update);
  update();
}

// Facebook connect opens in a new tab. When it finishes there, the My account
// tab refreshes itself so it shows the new connection (or the error).
if ('BroadcastChannel' in window) {
  const channel = new BroadcastChannel('srca-account');
  if (document.querySelector('[data-facebook-result]')) channel.postMessage('facebook-changed');
  if (document.querySelector('[data-facebook-connect]')) {
    channel.onmessage = event => {
      if (event.data === 'facebook-changed') location.replace('/account#facebook');
    };
  }
}


// The redirect after a successful native logout carries a device-lock marker.
const staffLogout = document.querySelector('[data-staff-logout]');
if (!staffLogout && window.SrcaSync?.isOfflineLocked()) {
  window.SrcaSync.lockDevice().catch(() => {});
}
if ('BroadcastChannel' in window && staffLogout) {
  const fieldChannel = new BroadcastChannel('srca-field');
  fieldChannel.addEventListener('message', event => {
    if (event.data.type === 'signed-out') location.replace('/login');
  });
}

if (staffLogout && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
}

for (const button of document.querySelectorAll('[data-password-toggle]')) {
  const input = document.getElementById(button.getAttribute('aria-controls'));
  const label = button.getAttribute('aria-label').slice(5);
  button.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.textContent = show ? 'Hide' : 'Show';
    button.setAttribute('aria-label', (show ? 'Hide ' : 'Show ') + label);
    button.setAttribute('aria-pressed', String(show));
  });
}
