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
