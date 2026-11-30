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

const subject = new URLSearchParams(window.location.search).get('subject');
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
