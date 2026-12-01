import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { programs, articles, impact } from './content.mjs';

const navigation = [['/', 'Home'], ['/about', 'About'], ['/join', 'Get involved'], ['/blog', 'Updates'], ['/contact', 'Contact']];
const assets = new Map([
  ['/site.css', ['site.css', 'text/css; charset=utf-8']],
  ['/site.js', ['site.js', 'text/javascript; charset=utf-8']],
  ['/coast.png', ['coast.png', 'image/png']],
]);

const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const link = (href, label, alternate = false) => `<a class="button${alternate ? ' button--outline' : ''}" href="${href}">${label}<span aria-hidden="true">↗</span></a>`;
const intro = (label, title, copy = '') => `<section class="intro wrap"><p class="eyebrow">${label}</p><h1>${title}</h1>${copy ? `<p class="lead">${copy}</p>` : ''}</section>`;
const programCards = () => programs.map((program, index) => `<article class="program ${program.tone}"><span class="program-icon" aria-hidden="true">${['✦', '≈', '↗'][index]}</span><h3>${escape(program.name)}</h3><p>${escape(program.description)}</p></article>`).join('');
const storyCards = entries => entries.map(article => `<article class="story"><a href="/post/${article.slug}"><div class="story-art ${article.tone}" aria-hidden="true"></div><div class="story-copy"><p class="eyebrow">${article.category}</p><h3>${article.title}</h3><p>${article.summary}</p><span class="story-link">Read update <span aria-hidden="true">↗</span></span></div></a></article>`).join('');

function layout(title, path, body) {
  const nav = navigation.map(([href, label]) => {
    const active = path === href || (href === '/blog' && path.startsWith('/post/'));
    return `<a href="${href}"${active ? ' aria-current="page"' : ''}>${label}</a>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#153d32"><title>${escape(title)} | SRCA</title><link rel="stylesheet" href="/site.css"><script src="/site.js" defer></script></head><body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="header"><div class="wrap header-inner"><a class="brand" href="/"><span class="brand-mark" aria-hidden="true">✳</span><span>Solomon Rise <br>&amp; Care Association</span></a><button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-nav" hidden>Menu</button><nav id="site-nav" aria-label="Main navigation">${nav}</nav></div></header>
  <main id="main" tabindex="-1">${body}</main>
  <footer class="footer"><div class="wrap footer-inner"><div><a class="brand" href="/"><span class="brand-mark" aria-hidden="true">✳</span><span>Solomon Rise <br>&amp; Care Association</span></a><p>Solomon Islands</p></div><nav aria-label="Footer"><a href="/contact">Contact</a><a href="/privacy-policy">Privacy</a><a href="/terms-and-conditions">Terms</a></nav></div></footer>
  </body></html>`;
}

function form(kind) {
  const email = `<label>Email address <input type="email" name="email" autocomplete="email" required></label>`;
  const names = `<div class="form-row"><label>First name <input name="firstName" autocomplete="given-name" required></label><label>Last name <input name="lastName" autocomplete="family-name" required></label></div>`;
  const fields = kind === 'newsletter' ? `${email}<label class="check"><input type="checkbox" name="consent" required> I’d like to receive email updates.</label>` : `${names}${email}<label>Subject <select name="subject"><option>General question</option><option>Volunteering</option><option>Partnership</option><option>Donation inquiry</option></select></label><label>Message <textarea name="message" rows="5" required></textarea></label>`;
  return `<form class="form" data-preview-form method="post"><p class="form-note">Preview only. Please use sample details.</p>${fields}<button class="button" type="submit">${kind === 'newsletter' ? 'Sign up' : 'Send message'} <span aria-hidden="true">↗</span></button><p class="form-status" role="status"></p></form>`;
}

function home() {
  const figures = impact.length ? `<dl class="grid three metrics">${impact.map(row => `<div><dt>${escape(row.label)}</dt><dd>${escape(row.value)}</dd><small>${escape(row.period)}</small></div>`).join('')}</dl>` : `<p>Verified figures will appear here once approved for publication.</p><ul class="grid three impact-areas" aria-label="Impact reporting areas">${programs.map(program => `<li>${escape(program.name)}</li>`).join('')}</ul>`;
  return `<section class="hero"><div class="hero-copy"><p class="eyebrow">Solomon Islands</p><h1>Opportunity starts close to home.</h1><p>Supporting education, everyday essentials and pathways to work in the Solomon Islands.</p><div class="actions">${link('/join', 'Get involved')}</div></div></section>
  <section class="impact section"><div class="wrap"><p class="eyebrow">Community impact</p><h2>Tracking what changes</h2>${figures}</div></section>
  <section class="wrap section"><p class="eyebrow">Our work</p><h2>Three ways to support communities</h2><div class="grid three">${programCards()}</div></section>
  <section class="wrap section"><div class="split split--feature"><div class="feature-art" aria-hidden="true"></div><div class="split-copy"><p class="eyebrow">Take part</p><h2>Find a way to help</h2><p>Ask about volunteering, partnerships or supporting a program.</p>${link('/join', 'Explore ways to help')}</div></div></section>
  <section class="wrap section"><p class="eyebrow">Updates</p><h2>From our three areas of work</h2><div class="grid three">${storyCards(articles)}</div></section>
  <section class="newsletter section"><div class="wrap split"><div><p class="eyebrow">Email updates</p><h2>Stay in touch</h2></div>${form('newsletter')}</div></section>`;
}

const pages = new Map([
  ['/', ['Home', home]],
  ['/about', ['About', () => `${intro('About SRCA', 'Working alongside communities.', 'Solomon Rise & Care Association focuses on education, basic human needs and job creation in the Solomon Islands.')}<div class="photo-band" aria-hidden="true"></div><section class="wrap section grid two"><article><h2>Our mission</h2><p>Support local access to learning, essential services and opportunities to earn a living.</p></article><article><h2>Our vision</h2><p>Communities with more opportunities to shape their futures.</p></article></section><section class="wrap section"><h2>Our programs</h2><div class="grid three">${programCards()}</div></section>`]],
  ['/join', ['Get involved', () => `${intro('Get involved', 'There’s more than one way to help.', 'Tell us what you’re interested in and we can talk about where your support could fit.')}<section class="wrap section grid three">${[['Volunteer', 'Ask about ways to contribute your time or skills.', 'Volunteering', 'gold'], ['Give', 'Ask the team about current giving options.', 'Donation inquiry', 'sea'], ['Partner', 'Start a conversation about sponsorship or collaboration.', 'Partnership', 'leaf']].map(([title, copy, subject, tone]) => `<article class="program ${tone}"><h2>${title}</h2><p>${copy}</p>${link(`/contact?subject=${encodeURIComponent(subject)}`, 'Contact us', true)}</article>`).join('')}</section>`]],
  ['/blog', ['Updates', () => `${intro('Updates', 'Stories and program notes.', 'These sample articles show how the site can present future SRCA updates.')}<section class="wrap section" aria-label="Latest updates"><div class="grid three">${storyCards(articles)}</div></section>`]],
  ['/contact', ['Contact', () => `<div class="photo-band photo-band--contact" aria-hidden="true"></div>${intro('Contact', 'Let’s talk.')}<section class="wrap section split"><div><h2>How can we help?</h2><p>Get in touch about a program, volunteering, giving or a partnership.</p></div>${form('contact')}</section>`]],
  ['/privacy-policy', ['Privacy', () => `${intro('Site information', 'Privacy')}<section class="wrap reading section"><p>This development preview does not collect or store form submissions. SRCA’s approved privacy policy will go here before launch.</p></section>`]],
  ['/terms-and-conditions', ['Terms', () => `${intro('Site information', 'Terms')}<section class="wrap reading section"><p>This is a development preview with draft content. SRCA’s approved terms will go here before launch.</p></section>`]],
]);

for (const article of articles) {
  pages.set(`/post/${article.slug}`, [article.title, () => `${intro(article.category, article.title, article.summary)}<article class="wrap reading article"><div class="story-art ${article.tone}" aria-hidden="true"></div>${article.paragraphs.map(p => `<p>${escape(p)}</p>`).join('')}<a href="/blog">← All updates</a></article><section class="wrap section"><h2>Related updates</h2><div class="grid two">${storyCards(articles.filter(entry => entry !== article))}</div></section>`]);
}

export async function publicWebsite(request, response, next) {
  const path = new URL(request.url, 'http://localhost').pathname.replace(/\/$/, '') || '/';
  const reserved = /^\/(admin|admin-assets|app|api|login|logout|account|dev-login|health)(\/|$)/.test(path);
  if (next && reserved) return next();
  const send = (status, type, body) => {
    response.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
    response.end(request.method === 'HEAD' ? undefined : body);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    return send(405, 'text/plain; charset=utf-8', 'This preview does not accept submissions.');
  }
  const asset = assets.get(path);
  if (asset) {
    try {
      return send(200, asset[1], await readFile(new URL(`./public/${asset[0]}`, import.meta.url)));
    } catch (error) {
      return send(error.code === 'ENOENT' ? 404 : 500, 'text/plain; charset=utf-8', 'Asset unavailable.');
    }
  }
  const page = pages.get(path);
  if (page) return send(200, 'text/html; charset=utf-8', layout(page[0], path, page[1]()));
  return send(404, 'text/html; charset=utf-8', layout('Page not found', path, `${intro('404', 'Page not found.')}<div class="wrap section">${link('/', 'Back to home')}</div>`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer(publicWebsite);
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () => console.log(`SRCA preview: http://localhost:${server.address().port}`));
}
