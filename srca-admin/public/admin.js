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

// Add staff: a fresh readable temporary password, like the server's suggestion.
const PASSWORD_WORDS = ['tide', 'reef', 'coral', 'palm', 'canoe', 'shell', 'lagoon', 'island', 'harbor', 'rain', 'garden', 'school'];
const randomBelow = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;
for (const button of document.querySelectorAll('[data-password-suggest]')) {
  button.addEventListener('click', () => {
    const word = () => PASSWORD_WORDS[randomBelow(PASSWORD_WORDS.length)];
    const input = document.getElementById(button.dataset.passwordSuggest);
    input.value = `${word()}-${word()}-${1000 + randomBelow(9000)}-${word()}`;
    input.focus();
  });
}
for (const button of document.querySelectorAll('[data-password-copy]')) {
  button.addEventListener('click', async () => {
    const input = document.getElementById(button.dataset.passwordCopy);
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      input.select();
      document.execCommand('copy');
    }
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  });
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
