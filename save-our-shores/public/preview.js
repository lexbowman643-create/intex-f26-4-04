for (const form of document.querySelectorAll('form')) {
  const submit = form.querySelector('button[aria-label="Submit"], button[type="submit"]');
  if (submit) submit.type = 'submit';

  form.addEventListener('submit', event => {
    event.preventDefault();
    let status = form.querySelector('[role="status"]');
    if (!status) {
      status = document.createElement('p');
      status.setAttribute('role', 'status');
      form.append(status);
    }
    status.hidden = false;
    status.textContent = 'Preview only. Nothing was sent.';
  });
}

const skip = document.querySelector('button[data-testid="skipToContentButton"], button[id*="SkipToContent"]');
skip?.addEventListener('click', () => {
  const main = document.querySelector('main');
  if (!main) return;
  main.tabIndex = -1;
  main.focus();
});
