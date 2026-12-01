const menu = document.querySelector('.menu-toggle');
const navigation = document.querySelector('#site-nav');
const desktop = window.matchMedia('(min-width: 53rem)');

function setMenu(open) {
  menu.hidden = desktop.matches;
  menu.textContent = open ? 'Close menu' : 'Menu';
  menu.setAttribute('aria-expanded', String(open));
  navigation.hidden = !desktop.matches && !open;
}

setMenu(false);
desktop.addEventListener('change', () => setMenu(false));
menu.addEventListener('click', () => setMenu(navigation.hidden));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
    setMenu(false);
    menu.focus();
  }
});

// Links from "Get involved" use short names; map them to the form's options.
const SUBJECT_ALIASES = { Volunteering: 'Volunteer or mentor', 'Donation inquiry': 'Donor or funder', Partnership: 'Business or employment partnership' };
const rawSubject = new URLSearchParams(window.location.search).get('subject');
const subject = SUBJECT_ALIASES[rawSubject] || rawSubject;
const subjectSelect = document.querySelector('select[name="subject"]');
if (subjectSelect && [...subjectSelect.options].some(option => option.value === subject)) {
  subjectSelect.value = subject;
}

for (const form of document.querySelectorAll('[data-preview-form]')) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    form.reset();
    form.querySelector('[role="status"]').textContent = 'Preview complete. Nothing was sent or stored.';
  });
}

// The inquiry form saves to SRCA's CRM. Sent in the background so the page
// doesn't reload; the server sends a confirmation email.
for (const form of document.querySelectorAll('[data-inquiry-form]')) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const status = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    const data = new URLSearchParams(new FormData(form));
    data.set('sourcePage', window.location.pathname);
    button.disabled = true;
    status.textContent = 'Sending…';
    try {
      const response = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: data });
      const result = await response.json();
      if (result.ok) {
        form.reset();
        status.textContent = 'Thank you! Your message was sent. We’ll reply within five business days.';
      } else {
        status.textContent = result.errors.join(' ');
      }
    } catch {
      status.textContent = 'We couldn’t send your message. Please check your connection and try again.';
    } finally {
      button.disabled = false;
    }
  });
}

const donationForm = document.querySelector('[data-donation-preview]');
if (donationForm) {
  const customAmount = donationForm.querySelector('[name="customAmount"]');
  const amountChoices = donationForm.querySelectorAll('[name="amount"]');
  customAmount.addEventListener('input', () => {
    if (customAmount.value) amountChoices.forEach(choice => { choice.checked = false; });
  });
  amountChoices.forEach(choice => choice.addEventListener('change', () => { customAmount.value = ''; }));
  donationForm.addEventListener('submit', event => {
    event.preventDefault();
    const amount = customAmount.value || donationForm.querySelector('[name="amount"]:checked')?.value;
    const status = donationForm.querySelector('[role="status"]');
    if (!amount || Number(amount) <= 0) {
      status.textContent = 'Please choose or enter a donation amount.';
      customAmount.focus();
      return;
    }
    status.textContent = `Thank you for choosing to give $${Number(amount).toFixed(2)}. Online payment is not connected yet, so no donation has been charged.`;
  });
}
