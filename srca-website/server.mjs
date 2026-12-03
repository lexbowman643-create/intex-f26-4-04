import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
const imageManifest = JSON.parse(await readFile(new URL('./image-manifest.json', import.meta.url), 'utf8'));
import { programs, articles, impact, managedSections, historicalValues } from './content.mjs';

const navigation = [['/', 'Home'], ['/about', 'About'], ['/join', 'Get involved'], ['/donate', 'Donate'], ['/blog', 'News'], ['/contact', 'Contact']];
const assets = new Map([
  ...Object.values(imageManifest).flat().map(image => [image.src, [image.src.slice(1), image.src.endsWith('.avif') ? 'image/avif' : 'image/webp']]),
  ['/site.css', ['site.css', 'text/css; charset=utf-8']],
  ['/site.js', ['site.js', 'text/javascript; charset=utf-8']],
  ['/solomon-islands.geojson', ['solomon-islands.geojson', 'application/geo+json; charset=utf-8']],
  ['/coast.png', ['coast.png', 'image/png']],
  ['/involvement.jpg', ['involvement.jpg', 'image/jpeg']],
  ['/mission-documentary.webp', ['mission-documentary.webp', 'image/webp']],
  ['/corey-lindley.jpg', ['corey-lindley.jpg', 'image/jpeg']],
  ['/srca-mark.svg', ['srca-mark.svg', 'image/svg+xml; charset=utf-8']],
  ['/srca-emblem.png', ['srca-emblem.png', 'image/png']],
  ['/srca-full-logo.png', ['srca-full-logo.png', 'image/png']],
  ...['schoolhouse', 'village-water', 'agriculture'].map(name => ['/about-' + name + '.jpg', ['about-' + name + '.jpg', 'image/jpeg']]),
  ['/schoolhouse.jpg', ['schoolhouse.jpg', 'image/jpeg']],
  ['/village-water.jpg', ['village-water.jpg', 'image/jpeg']],
  ['/agriculture.jpg', ['agriculture.jpg', 'image/jpeg']],
  ['/asset-credits.txt', ['asset-credits.txt', 'text/plain; charset=utf-8']],
  ['/fonts/DM-Sans-OFL.txt', ['fonts/DM-Sans-OFL.txt', 'text/plain; charset=utf-8']],
  ['/fonts/DM-Serif-Display-OFL.txt', ['fonts/DM-Serif-Display-OFL.txt', 'text/plain; charset=utf-8']],
  ...['dm-sans-400', 'dm-sans-500', 'dm-sans-600', 'dm-sans-700', 'dm-serif-display-400'].map(name => [`/fonts/${name}.ttf`, [`fonts/${name}.ttf`, 'font/ttf']]),
  ...['dm-sans-400', 'dm-sans-500', 'dm-sans-600', 'dm-sans-700', 'dm-serif-display-400'].map(name => [`/fonts/${name}.woff2`, [`fonts/${name}.woff2`, 'font/woff2']]),
]);

const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const link = (href, label, alternate = false) => `<a class="button${alternate ? ' button--outline' : ''}" href="${href}">${label}<span aria-hidden="true">↗</span></a>`;
const intro = (label, title, copy = '') => `<section class="intro wrap"><p class="eyebrow">${label}</p><h1>${title}</h1>${copy ? `<p class="lead">${copy}</p>` : ''}</section>`;
const programCards = () => programs.map((program, index) => `<article class="program ${program.tone}"><span class="program-icon" aria-hidden="true">${['✦', '≈', '↗'][index]}</span><h3>${escape(program.name)}</h3><p>${escape(program.description)}</p></article>`).join('');
const storyCards = entries => entries.map(article => `<article class="story"><a href="/post/${article.slug}"><div class="story-art ${article.tone}"><img src="${article.image}" alt="${escape(article.imageAlt)}" loading="lazy"></div><div class="story-copy"><p class="eyebrow">${escape(article.category)}</p><h3>${escape(article.title)}</h3><p>${escape(article.summary)}</p><span class="story-link">Read story <span aria-hidden="true">↗</span></span></div></a></article>`).join('');

// Only rewrite bundled, allowlisted images. Uploaded story URLs retain their existing behavior.
function responsiveImages(html) {
  return html.replace(/<img\b[^>]*>/g, tag => {
    const source = tag.match(/\bsrc="([^"]+)"/);
    const variants = source && imageManifest[source[1]];
    if (!variants) return tag;
    const logo = source[1] === '/srca-emblem.png';
    const hero = /class="hero-image"/.test(tag);
    const fallback = variants.find(v => v.width >= (logo ? 64 : 960)) || variants.at(-1);
    // Cover in the portrait mobile hero needs enough source pixels for its height too.
    tag = tag.replace(source[0], `src="${fallback.src}" srcset="${variants.map(v => `${v.src} ${v.width}w`).join(', ')}" sizes="${logo ? '56px' : hero ? '(max-width: 52rem) 780px, 100vw' : '(max-width: 52rem) calc(100vw - 40px), 50vw'}"`);
    if (!/\bwidth=/.test(tag)) tag = tag.replace('>', ` width="${fallback.width}" height="${fallback.height}">`);
    if (!/\bloading=/.test(tag)) tag = tag.replace('>', ` loading="${hero || logo ? 'eager' : 'lazy'}">`);
    if (!/\bdecoding=/.test(tag)) tag = tag.replace('>', ' decoding="async">');
    if (!hero && !logo && !/\bfetchpriority=/.test(tag)) tag = tag.replace('>', ' fetchpriority="low">');
    if (hero) {
      const avif = imageManifest['/coast.avif'];
      return `<picture class="hero-media"><source type="image/avif" srcset="${avif.map(v => `${v.src} ${v.width}w`).join(', ')}" sizes="(max-width: 52rem) 780px, 100vw">${tag}</picture>`;
    }
    return tag;
  });
}

function layout(title, path, body) {
  const nav = navigation.map(([href, label]) => {
    const active = path === href || (href === '/blog' && path.startsWith('/post/'));
    return `<a href="${href}"${active ? ' aria-current="page"' : ''}>${label}</a>`;
  }).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#153d32"><title>${escape(title)} | SRCA</title><link rel="stylesheet" href="/site.css"><script src="/site.js" defer></script></head><body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="header"><div class="wrap header-inner"><a class="brand" href="/"><img class="brand-mark" src="/srca-emblem.png" alt=""><span>Solomon Rise <br>&amp; Care Association</span></a><button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-nav" hidden>Menu</button><nav id="site-nav" aria-label="Main navigation">${nav}</nav></div></header>
  <main id="main" tabindex="-1">${body}</main>
  <footer class="footer"><div class="wrap footer-inner"><div><a class="brand" href="/"><img class="brand-mark" src="/srca-emblem.png" alt=""><span>Solomon Rise <br>&amp; Care Association</span></a><p>Solomon Islands</p><p class="academic-note">This BYU INTEX Fall 2026 academic project includes fictional sample records. Report approval is an internal review step. These records do not establish independently verified charity outcomes.</p></div><nav aria-label="Footer"><a href="/donate">Donate</a><a href="/contact">Contact</a><a href="/accountability">Accountability</a><a href="/privacy-policy">Privacy</a><a href="/terms-and-conditions">Terms</a><a href="/image-credits">Image credits</a></nav></div></footer>
  </body></html>`;
  return responsiveImages(html);
}

function form(kind) {
  const email = `<label>Email address <input type="email" name="email" autocomplete="email" required></label>`;
  const names = `<div class="form-row"><label>First name <input name="firstName" autocomplete="given-name" required></label><label>Last name <input name="lastName" autocomplete="family-name" required></label></div>`;
  if (kind === 'newsletter') {
    return `<form class="form" data-preview-form method="post"><p class="form-note">This form does not subscribe you. <a href="/contact">Contact us</a> to request updates.</p>${email}<label class="check"><input type="checkbox" name="consent" required> I’d like to receive email updates.</label><button class="button" type="submit">Sign up <span aria-hidden="true">↗</span></button><p class="form-status" role="status"></p></form>`;
  }
  const fields = `${names}${email}<label>Phone (optional) <input type="tel" name="phone" autocomplete="tel"></label><label>Organization and role (if applicable) <input name="organization" autocomplete="organization-title"></label><label>Country / state <input name="location" autocomplete="country-name"></label><label>Inquiry type <select name="subject" required><option value="">Choose an inquiry type</option><option>Donor or funder</option><option>University partnership or student project</option><option>Business or employment partnership</option><option>Volunteer or mentor</option><option>General question</option><option>Other</option></select></label><fieldset class="interest"><legend>Area(s) of interest</legend><label class="check"><input type="checkbox" name="pillars" value="Education"> Education</label><label class="check"><input type="checkbox" name="pillars" value="Clean water and shelter"> Clean water and shelter</label><label class="check"><input type="checkbox" name="pillars" value="Food support"> Food support</label><label class="check"><input type="checkbox" name="pillars" value="Job creation"> Job creation</label></fieldset><label>How would you like to support SRCA? <select name="support"><option value="">Select (optional)</option><option>Funding</option><option>Student projects</option><option>Mentoring or expertise</option><option>In-kind support</option><option>Partnership</option><option>Learning more</option></select></label><label>Giving range (if applicable) <input name="givingRange" placeholder="Optional"></label><label>University / program (if applicable) <input name="university"></label><label>Your message <textarea name="message" rows="5" required></textarea></label><label class="check"><input type="checkbox" name="newsletter"> I’d like to receive occasional email updates.</label><label class="check"><input type="checkbox" name="consent" required> I agree that SRCA may contact me about this inquiry.</label>`;
  // Posts to the staff site's CRM (srca-admin/routes/public-api.js). Works without JavaScript too;
  // site.js sends it in the background and shows the result in place.
  const honeypot = `<div class="hp" aria-hidden="true"><label>Leave this field empty <input name="website" tabindex="-1" autocomplete="off"></label></div>`;
  return `<form class="form" data-inquiry-form method="post" action="/api/public/inquiries">${fields}${honeypot}<button class="button" type="submit">Send inquiry <span aria-hidden="true">↗</span></button><p class="form-status" role="status" aria-live="polite"></p></form>`;
}
function inquiryConfirmation(hidden = false) {
  return `<section class="wrap section inquiry-success" data-inquiry-success${hidden ? ' hidden' : ''}>
    <div class="inquiry-success-card">
      <span class="inquiry-success-mark" aria-hidden="true">✓</span>
      <h1 tabindex="-1">Thank you for reaching out!</h1>
      <p>We’ve received your message and aim to reply within five business days.</p>
      <a class="button" href="/">Return to Home</a>
    </div>
  </section>`;
}
const missionVideo = () => `<section class="mission-video section" aria-labelledby="mission-video-heading"><div class="wrap">
  <h2 id="mission-video-heading">More than a mission. A better tomorrow.</h2>
  <p class="mission-video-intro">Meet the people, communities, and stories inspiring our mission.</p>
  <div class="video-facade" data-mission-video><button type="button" data-play-mission aria-label="Play the SRCA inspirational documentary">
    <img class="video-thumbnail" loading="lazy" src="/mission-documentary.webp" width="960" height="540" alt="" decoding="async">
    <span class="video-play" aria-hidden="true">&#9654;</span>
  </button></div>
</div></section>`;

function home(hero = undefined, figuresSource) {
  const impact = historicalFigures(figuresSource);
  const impactRows = [
    { image: '/schoolhouse.jpg', alt: 'Students and community members outside a school in the Solomon Islands', label: 'Education', stats: [impact[0]] },
    { image: '/village-water.jpg', alt: 'A community water point in the Solomon Islands', label: 'Basic human needs', stats: [impact[1]] },
    { image: '/agriculture.jpg', alt: 'Local students learning practical agriculture skills in the Solomon Islands', label: 'Local opportunity', stats: [impact[5]] },
  ];
  const figures = impactRows.map((row, index) => `<article class="impact-row${index % 2 ? ' impact-row--reverse' : ''}"><div class="impact-photo"><img src="${row.image}" alt="${escape(row.alt)}" loading="lazy"></div><div class="impact-copy"><p class="eyebrow">${escape(row.label)}</p><div class="impact-stats">${row.stats.map(stat => `<div class="impact-stat"><strong>${escape(stat.value)}</strong><span>${escape(stat.label)}</span></div>`).join('')}</div></div></article>`).join('');
  return `<section class="hero"><img class="hero-image" src="/coast.png" alt="" fetchpriority="high"><div class="hero-copy"><p class="eyebrow">Solomon Islands</p><h1>${escape((hero || managedSections[0]).title)}</h1><p>${escape((hero || managedSections[0]).body)}</p><div class="actions">${link('/join', 'Get involved')}</div></div></section>
  ${missionVideo()}
  <section class="impact section"><div class="wrap"><h2>Community impact reporting</h2><div class="impact-live" data-live-impact role="status" hidden></div><header class="impact-history-heading" id="historical-impact"><h3>Historical results - November 2026</h3><p>Supplied November 2026 program figures. The figures have no independent audit.</p></header><div class="impact-stories">${figures}</div><dl class="impact-history-summary">${[impact[2], impact[3], impact[4]].map(stat => `<div><dt>${escape(stat.label)}</dt><dd>${escape(stat.value)}</dd></div>`).join('')}</dl></div></section>
  <section class="map section" aria-label="Impact map"><div class="wrap"><p class="eyebrow">Where our work happens</p><h2>Impact map</h2><p class="map-intro">A closer look at where SRCA supports people across the Solomon Islands — from the capital to rural communities.</p><div class="map-board" data-impact-map><div class="map-board-placeholder" role="status">Loading impact map…</div></div><noscript><p class="map-noscript">The impact map needs JavaScript to display positions. Live results require JavaScript; November 2026 historical results are shown above.</p></noscript></div></section>
  <section class="wrap section"><div class="split split--feature"><div class="feature-art" aria-hidden="true"><img src="/coast.png" alt="" loading="lazy"></div><div class="split-copy"><p class="eyebrow">Take part</p><h2>Find a way to help</h2><p>Ask about volunteering, partnerships or supporting a program.</p>${link('/join', 'Explore ways to help')}</div></div></section>
  <section class="newsletter section"><div class="wrap split"><div><p class="eyebrow">Email updates</p><h2>Stay in touch</h2></div>${form('newsletter')}</div></section>`;
}

function historicalFigures(section) {
  const values = historicalValues(section?.body);
  return values ? impact.map((stat, i) => ({ ...stat, value: values[i] })) : impact;
}

function about(founder = managedSections[1], results = null, figuresSource) {
  const impact = historicalFigures(figuresSource);
  const pillars = [
    { name: programs[0].name, id: 'education', image: '/about-schoolhouse.jpg', alt: 'School community in the Solomon Islands', stats: [impact[0]],
      mission: programs[0].description,
      detail: 'School fees can keep children out of the classroom. SRCA supports fees from nursery through Form 7. For families without income, support can also include uniforms, books and school supplies.' },
    { name: programs[1].name, id: 'basic-needs', image: '/about-village-water.jpg', alt: 'Water collection at a village tap', stats: [impact[1], impact[2], impact[4]],
      mission: programs[1].description,
      detail: 'Water, sanitation, shelter and food are foundations for daily life. SRCA supports WASH stations with water tanks, toilets, showers and sinks, repairs and rebuilds homes, and provides food support for widows and single mothers in need.' },
    { name: programs[2].name, id: 'job-creation', image: '/about-agriculture.jpg', alt: 'Practical agriculture instruction', stats: [impact[3], impact[5]],
      mission: programs[2].description,
      detail: 'A job first, then a business. SRCA focuses on practical, paid work so people can build experience and skills before taking on the risks of running an enterprise. Its microloan experience helped shape this approach.' },
  ];
  const sections = pillars.map((pillar, index) => {
    const profiles = (results?.businesses || []).filter(profile => profile.pillar === pillar.name);
    return `<section class="about-pillar section about-pillar--${pillar.id}" aria-labelledby="pillar-${pillar.id}"><div class="wrap">
      <div class="about-pillar-main${index % 2 ? ' about-pillar-main--reverse' : ''}"><figure><img src="${pillar.image}" alt="${escape(pillar.alt)}" width="800" height="600" loading="lazy" decoding="async"><figcaption>Illustrative image. <a href="/image-credits">Image credits</a>.</figcaption></figure>
      <div class="about-pillar-copy"><p class="eyebrow">Our three pillars</p><h2 id="pillar-${pillar.id}">${escape(pillar.name)}</h2><p class="lead">${escape(pillar.mission)}</p><p>${escape(pillar.detail)}</p>
      <p class="data-note">Historical program results as of November 2026.</p><dl class="about-pillar-stats">${pillar.stats.map(stat => `<div><dt>${escape(stat.label)}</dt><dd>${escape(stat.value)}</dd></div>`).join('')}</dl></div></div>
      ${profiles.length ? `<div class="about-pillar-profiles"><h3>Approved business profiles</h3><p class="data-note">Profiles may include fictional academic sample records. Latest approval: ${escape(results.asOf ? new Date(results.asOf).toISOString().slice(0, 10) : 'date unavailable')}. Employee positions are not unique beneficiaries; reporting months may differ.</p><div class="grid three">${profiles.map(profile => `<article class="program"><h4>${escape(profile.name)}</h4>${profile.province ? `<p>${escape(profile.province)}</p>` : ''}<p>Reporting month: ${escape(profile.month || 'not recorded')}</p><p>Employee positions: ${escape(profile.employees ?? 'not reported')}</p></article>`).join('')}</div></div>` : ''}
    </div></section>`;
  }).join('');
  return `<section class="about-purpose section"><div class="wrap about-story grid two"><div><p class="eyebrow">About SRCA</p><h1>Opportunity with dignity.</h1></div><div><p>Solomon Rise &amp; Care Association (SRCA) is a charitable organization based in Honiara. Its mission is to uplift families in the Solomon Islands by bridging the gap between need and opportunity, with dignity, faith and self-reliance.</p><p>Education, basic human needs and job creation guide the work. Historical program figures below are separate from approved live reporting.</p></div></div></section>
  ${sections}
  <section class="wrap section founder-section"><figure class="founder-portrait"><img src="${founder.hasPhoto ? `/media/founder/${founder.versionId}` : '/corey-lindley.jpg'}" alt="Portrait of ${escape(founder.summary || managedSections[1].summary)}" loading="lazy"><figcaption><strong>${escape(founder.summary || managedSections[1].summary)}</strong><span>Co-founder</span></figcaption></figure><div class="founder-copy"><p class="eyebrow">Our beginnings</p><h2>${escape(founder.title)}</h2><p>Established in 2025, SRCA responds to needs identified by local Church leaders and community members.</p>${founder.body.split(/\r?\n\s*\r?\n/).map(paragraph => `<p>${escape(paragraph)}</p>`).join('')}</div></section>
  <section class="wrap reading section"><h2>Accountability and transparency</h2><p><a href="/accountability">How we measure, review and publish results</a>, including the organizational information available today.</p>${link('/join', 'Get involved')}</section>`;
}

const pages = new Map([
  ['/accountability', ['Accountability and transparency', () => `${intro('Accountability', 'How we report our work.', 'Understand where our public results come from, what they measure and what is not yet published.')}<section class="wrap reading section">
    <h2>From field reports to public results</h2><p>Staff record field activity for review. Authorized managers and administrators can approve reports, reject them or return them to pending review. Approval is an internal review step, not an independent audit.</p>
    <p>Live public results and the impact map use the latest approved business-metrics report for each active business. Pending and rejected reports are excluded. The reporting dataset can include fictional academic sample records.</p>
    <h2>What the numbers mean</h2><p>Employee positions are not a count of unique people: one person may hold more than one position. Business snapshots may cover different reporting months. We do not combine these figures with school support, water access or other beneficiary measures, and we do not sum beneficiaries across reports that cannot establish unique people.</p>
    <p>Profile cards show their reporting month, and live results show the latest approval date. That date describes review timing, not a claim that every activity happened on that day. Map locations are approximate. Projects without linked eligible reports are not presented as verified live map results. The live reporting block appears when eligible reports are available.</p>
    <h2>Historical results and live reporting</h2><p>The November 2026 figures are historical program statistics supplied to the website team. They remain separately labeled and are not added to the live field-report snapshots. They are not presented as independently audited figures. <a href="/">View historical and live impact reporting</a>.</p>
    <h2>Organization and governance information</h2><p>Our <a href="/about">About page</a> provides the existing organizational background, co-founder information and three pillars: Education, Basic human needs and Job creation. This website does not currently publish a verified board roster, legal registration documentation, audited financial statements or a confirmed partner directory. We do not infer organizational partnerships from a founder's employment history or from an invitation to collaborate.</p>
    <h2 id="donors">Information for donors</h2><p>The <a href="/donate">giving page</a> identifies whether checkout is in sandbox, demonstration or payment mode. Sandbox and demonstration activity is not a real donation. Returning from checkout alone does not confirm payment; the donation-status page waits for provider confirmation.</p><p>No verified financial allocation percentages, tax-deductibility determination or approved refund policy have been supplied for publication here. <a href="/contact?subject=Donor%20or%20funder">Ask SRCA about giving, receipts, refunds or financial documentation</a> before relying on an assumption.</p>
    <h2>Privacy, questions and corrections</h2><p>Public reporting does not publish private field notes, beneficiary identities or individual consent records. Read the <a href="/privacy-policy">privacy information</a> and <a href="/terms-and-conditions">terms information</a>; these pages identify material still awaiting organizational approval.</p><p>Use the <a href="/contact">contact form</a> to ask about governance, partnerships, a reported result or a correction. Verified direct public phone, email and mailing details have not been supplied for this website.</p>
  </section>`]],
  ['/', ['Home', home]],
  ['/about', ['About', about]],
  ['/join', ['Get involved', () => `${intro('Get involved', 'There’s more than one way to help.', 'Tell us what you’re interested in and we can talk about where your support could fit.')}<section class="wrap section involvement-story">
  <div class="involvement-story-inner"><figure class="involvement-photo">
  <img src="/involvement.jpg"
       alt="Students attending an English lesson in the Solomon Islands"
       loading="lazy">
  <figcaption>Illustrative photo: U.S. Navy / Jacob Woitzel, 2022. Not an SRCA activity.</figcaption>
</figure>
    <p class="eyebrow">An illustrative story</p>
    <h2>One opportunity can change everything.</h2>
    <p>Imagine a young girl in the Solomon Islands who dreams of becoming a teacher. Her family works hard, but school supplies and everyday necessities are difficult to afford.</p>
    <p>Now imagine what becomes possible when clean water is closer to home, her parents have reliable employment, and she has the resources to continue her education.</p>
    <p>One opportunity becomes another. A family grows stronger. A community begins to thrive.</p>
    <h3>Be part of what comes next.</h3>
    <small>This fictional story illustrates the possibilities created through community support.</small>
  </div>
</section>
${missionVideo()}
<section class="wrap section grid three">${[['Volunteer', 'Ask about ways to contribute your time or skills.', 'Volunteering', 'gold'], ['Give', 'Support education, essential needs and pathways to local work.', 'Donation inquiry', 'sea'], ['Partner', 'Start a conversation about sponsorship or collaboration.', 'Partnership', 'leaf']].map(([title, copy, subject, tone]) => `<article class="program ${tone}"><h2>${title}</h2><p>${copy}</p>${title === 'Give' ? link('/donate', 'Explore giving', true) + link('/contact?subject=Donor%20or%20funder', 'Donor inquiries', true) : link(`/contact?subject=${encodeURIComponent(subject)}`, 'Contact us', true)}${title === 'Partner' ? link('/contact?subject=University%20partnership%20or%20student%20project', 'University and student inquiries', true) : ''}</article>`).join('')}</section>`]],
  ['/donate/thanks', ['Donation status', () => `<section class="wrap section thanks-hero">
<div class="thanks-mark" aria-hidden="true"><img src="/srca-emblem.png" alt="" width="72" height="72"></div>
<p class="eyebrow">Solomon Rise &amp; Care Association</p>
<h1 id="donation-heading">Awaiting payment confirmation</h1>
<p id="donation-status" role="status" aria-live="polite">We have not confirmed a donation yet. Returning to this page alone does not confirm one.</p>
<div class="thanks-actions"><button type="button" id="check-donation" class="button">Check payment status</button></div>
<noscript>Enable JavaScript to confirm your donation and share SRCA's work, or contact SRCA for help.</noscript>
</section>
<section class="wrap section celebration-card" id="share-card" hidden>
<p class="celebration-kicker" id="thanks-kicker">Pass the Impact Forward</p>
<h2 id="thanks-title">Thank you — your gift makes a real difference.</h2>
<p id="thanks-message" class="thanks-message">Your generosity helps SRCA support communities across the Solomon Islands through education, essential needs, and opportunities for a brighter future.</p>
<div class="thanks-detail" id="thanks-detail" hidden><strong id="thanks-amount"></strong><span id="thanks-name"></span></div>
<figure class="thanks-photo"><img src="/village-water.jpg" alt="A community member carries water at a village tap in the Solomon Islands"> <figcaption>Illustrative photo: Irene Scott / AusAID (CC BY). Not an SRCA activity.</figcaption></figure>
<p class="thanks-prompt"><strong>Share the work — and help it grow.</strong> A gift shared can become another gift for the communities we serve.</p>
<div class="share-actions">
<button class="share-btn share-btn--facebook" data-share="facebook" type="button">Share on Facebook</button>
<button class="share-btn share-btn--instagram" data-share="instagram" type="button"><span>Instagram</span></button>
<button class="share-btn share-btn--x" data-share="x" type="button">Share on X</button>
<button class="share-btn share-btn--link" data-share="copylink" type="button">Copy your link</button>
</div><p id="share-meta" role="status" aria-live="polite"></p>
<p class="thanks-optional">Sharing is optional — your donation is complete either way. <a href="/">Back to the SRCA home page</a></p></section>`]],
  ['/donate', ['Donate', () => `${intro('Make a difference', 'Give where it matters.', 'Choose an amount and help support families across the Solomon Islands.')}<section class="wrap section donation-simple"><div class="donation-panel"><p class="eyebrow">Your gift</p><h2>Choose your donation amount</h2><form class="form" data-donation-form method="post" action="/api/public/donations/checkout"><fieldset class="donation-amounts"><legend>Donation amount (USD)</legend><div class="amount-options"><label><input type="radio" name="amount" value="25" checked><span>$25</span></label><label><input type="radio" name="amount" value="50"><span>$50</span></label><label><input type="radio" name="amount" value="100"><span>$100</span></label><label><input type="radio" name="amount" value="250"><span>$250</span></label></div></fieldset><label>Or enter another amount <div class="custom-amount"><span>$</span><input type="number" name="customAmount" min="1" step="1" inputmode="numeric" placeholder="Other amount" aria-label="Custom donation amount"></div></label><fieldset class="donation-frequency"><legend>How often</legend><div class="amount-options"><label><input type="radio" name="frequency" value="one_time" checked><span>One time</span></label><label><input type="radio" name="frequency" value="monthly"><span>Monthly</span></label></div></fieldset><label>Where your gift goes <select name="designation"><option value="where_needed">Where it’s needed most</option><option value="education">Education</option><option value="basic_needs">Clean water and shelter</option><option value="job_creation">Job creation</option></select></label><input type="hidden" name="ref" value=""><button class="button donate-button" type="submit">Donate <span aria-hidden="true">↗</span></button><p class="form-note">You’ll finish on a secure payment page. SRCA never sees your card details.</p><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`]],
  ['/blog', ['News', () => `${intro('News', 'Stories and program notes.', 'Illustrative program articles.')}<section class="wrap section" aria-label="Latest news"><div class="grid three">${storyCards(articles)}</div></section>`]],
  ['/contact', ['Contact', () => `<div data-contact-content>${intro('Contact SRCA', 'Let’s start a conversation.', 'Interested in supporting the work, exploring a partnership or learning more? Tell us a little about what brings you here.')}<section class="wrap section contact-layout grid two"><aside class="contact-aside"><p class="eyebrow">Connect with us</p><h2>Good things begin with a conversation.</h2><p>We welcome inquiries from individuals, funders, universities, businesses and community partners.</p><div class="contact-audience"><div><h3>Support the work</h3><p>Ask about helping with education, essential needs or job creation.</p></div><div><h3>Explore a partnership</h3><p>Propose a university partnership, student project or research collaboration. Tell us what you hope to do and the timing you have in mind.</p></div></div><p class="contact-note">Please use this form to contact SRCA. Verified direct contact details are not yet published.</p></aside><div class="contact-form-wrap"><p class="eyebrow">Send an inquiry</p><h2>How can we help?</h2>${form('contact')}</div></section></div>${inquiryConfirmation(true)}`]],
  ['/contact/thanks', ['Thank you', () => inquiryConfirmation()]],
  ['/privacy-policy', ['Privacy', () => `${intro('Site information', 'Privacy')}<section class="wrap reading section"><p>When you send the inquiry form, SRCA stores what you enter (your name, email, any optional details and your message) so our staff can reply, and sends you a confirmation email. We use it only to respond to you and, if you ticked the box, to send occasional updates. A summary of your message may be processed by an AI service to help our small team sort inquiries; a person reviews every reply before it is sent. To see, correct or delete your information, <a href="/contact">contact us</a>. SRCA’s full approved privacy policy will go here before launch.</p></section>`]],
  ['/image-credits', ['Image credits', () => `${intro('Site information', 'Image and font credits')}<section class="wrap reading section"><p>The photos on this site are illustrative. They are not photos of SRCA projects. Each is used under the license listed, and is hosted on this site.</p>
    <h2>Photos</h2><ul>
      <li><strong>Schoolhouse</strong>: “Solomon Schoolhouse” by Alex DeCiccio, <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>. <a href="https://commons.wikimedia.org/wiki/File:Solomon_Schoolhouse.jpg">Source on Wikimedia Commons</a>.</li>
      <li><strong>Village water</strong>: “Jake Ward collects water in a bucket from a village tap” by Irene Scott/AusAID, <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>. <a href="https://commons.wikimedia.org/wiki/File:Jake_Ward_collects_water_in_a_bucket_from_a_village_tap._(10705623996).jpg">Source on Wikimedia Commons</a>.</li>
      <li><strong>Agriculture class</strong>: “Teacher Thelma Awasi teaches the students skills in agriculture including organic farming and keeping chickens” by the Department of Foreign Affairs and Trade, <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>. <a href="https://commons.wikimedia.org/wiki/File:Teacher_Thelma_Awasi_teaches_the_students_skills_in_agriculture_including_organic_farming_and_keeping_chickens._(10728453234).jpg">Source on Wikimedia Commons</a>.</li>
    </ul><p>Only Wikimedia’s resizing and our own resizing and cropping have been applied.</p>
    <h2>Map</h2><p>Solomon Islands coastlines are derived from <a href="https://www.geoboundaries.org/">geoBoundaries</a> (data from the Solomon Islands National Statistics Office and UN OCHA ROAP), <a href="https://creativecommons.org/licenses/by/3.0/igo/">CC BY 3.0 IGO</a>. They have been simplified and grouped by province.</p>
    <h2>Fonts</h2><p>DM Sans and DM Serif Display from Google Fonts, under the SIL Open Font License (<a href="/fonts/DM-Sans-OFL.txt">DM Sans license</a>, <a href="/fonts/DM-Serif-Display-OFL.txt">DM Serif Display license</a>).</p>
    <h2>Video</h2><p>The documentary thumbnail is from <a href="https://www.youtube.com/watch?v=SdPi1J95JD0">SRCA’s documentary on YouTube</a>.</p>
    <p class="small">A plain-text version is available at <a href="/asset-credits.txt">asset-credits.txt</a>.</p></section>`]],
  ['/terms-and-conditions', ['Terms', () => `${intro('Site information', 'Terms')}<section class="wrap reading section"><p>Terms are awaiting SRCA approval. <a href="/contact">Contact us</a> with questions about using this site.</p></section>`]],
]);

for (const article of articles) {
  pages.set(`/post/${article.slug}`, [article.title, () => `${intro(article.category, article.title, article.summary)}<article class="wrap reading article"><div class="story-art ${article.tone}"><img src="${article.image}" alt="${escape(article.imageAlt)}"></div>${article.paragraphs.map(p => `<p>${escape(p)}</p>`).join('')}<a href="/blog">← All news</a></article><section class="wrap section"><h2>Related updates</h2><div class="grid two">${storyCards(articles.filter(entry => entry !== article))}</div></section>`]);
}

export const isReservedNewsSlug = slug => pages.has(`/post/${slug}`);

function newsCard(story) {
  const original = articles.find(article => article.slug === story.slug);
  return {
    ...story,
    summary: story.summary || story.excerpt || '',
    category: original?.category || 'SRCA story',
    tone: original?.tone || 'sea',
    image: story.hasPhoto ? `/post/${story.slug}/photo/${story.versionId}` : (original?.image || '/coast.png'),
    imageAlt: story.hasPhoto ? '' : (original?.imageAlt || ''),
  };
}

export async function publicWebsite(request, response, next, news, donations = { provider: 'demo', testMode: true }) {
  const path = new URL(request.url, 'http://localhost').pathname.replace(/\/$/, '') || '/';
  if (next && /^\/(admin|admin-assets|app|api|auth|login|logout|account|dev-login|health)(\/|$)/.test(path)) return next();
  const send = (status, type, body) => {
    let payload = body;
    if (status !== 304 && /^(text\/|application\/(?:javascript|geo\+json)|image\/svg)/.test(type)) {
      response.setHeader('Vary', 'Accept-Encoding');
      if (/\bgzip\b/.test(request.headers?.['accept-encoding'] || '') && Buffer.byteLength(body) > 1024) {
        payload = gzipSync(body);
        response.setHeader('Content-Encoding', 'gzip');
      }
    }
    response.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
    response.end(request.method === 'HEAD' ? undefined : payload);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    return send(405, 'text/plain; charset=utf-8', 'Submissions are unavailable at this address.');
  }
  const asset = assets.get(path);
  if (asset) {
    try {
      const bytes = await readFile(new URL(`./public/${asset[0]}`, import.meta.url));
      const etag = 'W/"' + createHash('sha256').update(bytes).digest('hex') + '"';
      // Only content-addressed assets are immutable. Mutable CSS/JS/fonts revalidate.
      response.setHeader('Cache-Control', path.startsWith('/optimized/') ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate');
      response.setHeader('ETag', etag);
      if (request.headers?.['if-none-match'] === etag) return send(304, asset[1], '');
      return send(200, asset[1], bytes);
    } catch (error) {
      return send(error.code === 'ENOENT' ? 404 : 500, 'text/plain; charset=utf-8', 'Asset unavailable.');
    }
  }
  if (news) {
    const post = /^\/post\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/photo\/(\d+))?$/.exec(path);
    try {
      if (path === '/blog') {
        const stories = await news.listNewsStories();
        response.setHeader('Cache-Control', 'no-store');
        const body = `${intro('News', 'Stories and program notes.')}<section class="wrap section" aria-label="Latest news"><div class="grid three">${storyCards(stories.map(newsCard))}</div></section>`;
        return send(200, 'text/html; charset=utf-8', layout('News', path, body));
      }
      if (post) {
        await news.ensureInitialContent();
        response.setHeader('Cache-Control', 'no-store');
        if (post[2]) {
          const photo = await news.getNewsPhoto(post[1], post[2]);
          if (photo) return send(200, photo.type, photo.data);
        } else {
          const story = await news.getNewsStory(post[1]);
          if (story) {
            const card = newsCard(story);
            const paragraphs = story.body.split(/\r?\n\s*\r?\n/).map(paragraph => `<p>${escape(paragraph)}</p>`).join('');
            const body = `${intro(escape(card.category), escape(story.title), story.summary ? escape(story.summary) : '')}<article class="wrap reading article"><div class="story-art ${card.tone}"><img src="${card.image}" alt="${escape(card.imageAlt)}"></div>${paragraphs}<a href="/blog">← All news</a></article>`;
            return send(200, 'text/html; charset=utf-8', layout(story.title, path, body));
          }
        }
      }
    } catch (err) {
      if (path !== '/blog') throw err;
      console.error('[news]', err.code || err.message);
      response.setHeader('Cache-Control', 'no-store');
      return send(503, 'text/html; charset=utf-8', layout('News', path, intro('News', 'News is temporarily unavailable.')));
    }
  }
  const page = news && path.startsWith('/post/') ? undefined : pages.get(path);
  if (news && /^\/media\/founder\/\d+$/.test(path)) {
    response.setHeader('Cache-Control', 'no-store');
    const photo = await news.getManagedPhoto('about-founder', path.split('/').at(-1));
    return photo ? send(200, photo.type, photo.data) : send(404, 'text/plain; charset=utf-8', 'Photo unavailable.');
  }
  let section, figuresSource;
  if (news && (path === '/' || path === '/about')) {
    try {
      [section, figuresSource] = await Promise.all([
        news.getManagedSection(path === '/' ? 'home-hero' : 'about-founder'),
        news.getManagedSection('historical-impact'),
      ]);
    } catch (err) {
      console.error('[page content]', err.code || err.message);
    }
  }
  if (page) {
    let body = path === '/' ? home(section, figuresSource) : page[1](section);
    if (path === '/' || path === '/about') response.setHeader('Cache-Control', 'no-store');
    if (path === '/about') {
      let results;
      try { results = news ? await news.publicResults() : null; } catch { results = null; }
      body = about(section, results, figuresSource);
    }
    if (path === '/contact') {
      const aliases = { 'University or student project': 'University partnership or student project', Volunteering: 'Volunteer or mentor', 'Donation inquiry': 'Donor or funder', Partnership: 'Business or employment partnership' };
      const requested = new URL(request.url, 'http://localhost').searchParams.get('subject');
      const selected = aliases[requested] || requested;
      if (['Donor or funder', 'University partnership or student project', 'Business or employment partnership', 'Volunteer or mentor', 'General question', 'Other'].includes(selected)) body = body.replace('<option>' + selected + '</option>', '<option selected>' + selected + '</option>');
      response.setHeader('Cache-Control', 'no-store');
    }

    if (path === '/donate' || path === '/donate/thanks') {
      const presentation = process.env.PRESENTATION_MODE === 'on';
      if (presentation && path === '/donate') body = `<section class="wrap section donation-simple"><div class="donation-panel presentation-panel"><p class="eyebrow">Presentation demo</p><h2>Simulated donation</h2><p class="form-note">This is a <strong>simulated donation for presentation purposes</strong>. No payment is processed and nothing is recorded.</p><form class="form" data-presentation-form method="post" action="/api/public/donations/presentation"><fieldset class="donation-amounts"><legend>Simulated donation amount (USD)</legend><div class="amount-options"><label><input type="radio" name="amount" value="0" checked><span>$0</span></label><label><input type="radio" name="amount" value="25"><span>$25</span></label><label><input type="radio" name="amount" value="100"><span>$100</span></label><label><input type="radio" name="amount" value="1000"><span>$1,000</span></label></div></fieldset><label>Or enter a demonstration amount <div class="custom-amount"><span>$</span><input type="number" name="customAmount" min="0" step="1" inputmode="numeric" placeholder="0" aria-label="Custom demonstration amount"></div></label><button class="button donate-button" type="submit">Donate (demo) <span aria-hidden="true">↗</span></button><p class="form-status" role="status" aria-live="polite"></p></form></div></section>`;
      if (presentation && path === '/donate/thanks' && new URL(request.url, 'http://localhost').searchParams.get('demo') === '1') {
        body = body.replace('id="share-card" hidden', 'id="share-card" data-presentation="true"')
          .replace('<h1 id="donation-heading">Awaiting payment confirmation</h1>', '<h1 id="donation-heading">Presentation simulation</h1>')
          .replace('We have not confirmed a donation yet. Returning to this page alone does not confirm one.', 'Simulation only. No payment was processed and no donation or analytics were recorded.')
          .replace('<div class="thanks-actions"><button type="button" id="check-donation" class="button">Check payment status</button></div>', '')
          .replace('<div class="thanks-detail" id="thanks-detail" hidden><strong id="thanks-amount"></strong><span id="thanks-name"></span></div>', '');
      }
      if (path === '/donate') {
        const ref = new URL(request.url, 'http://localhost').searchParams.get('ref') || '';
        if (/^[A-Za-z0-9_-]{24,40}$/.test(ref)) body = body.replace('name="ref" value=""', 'name="ref" value="' + ref + '"');
      }
      const notice = presentation ? 'Presentation mode: simulated only. No payments or records.'
        : donations.provider === 'demo' ? 'Demo donation: no payment is taken.'
        : donations.provider === 'unavailable' ? 'Online donations are temporarily unavailable.'
        : donations.testMode ? 'Sandbox donation: test payments only. No real money is collected.' : 'Secure donation through Stripe.';
      body = '<p class="wrap note" role="status">' + notice + '</p><p class="wrap note"><a href="/accountability#donors">Donor transparency and questions</a></p>' + body;
      if (!presentation && donations.provider === 'unavailable') body = body.replace('<button class="button donate-button"', '<button disabled class="button donate-button"');
      response.setHeader('Cache-Control', 'no-store');
    }
    return send(200, 'text/html; charset=utf-8', layout(page[0], path, body));
  }
  return send(404, 'text/html; charset=utf-8', layout('Page not found', path, `${intro('404', 'Page not found.')}<div class="wrap section">${link('/', 'Back to home')}</div>`));
}

// Importing this renderer must never bind Express's production PORT.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer(publicWebsite);
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () => console.log(`SRCA preview: http://localhost:${server.address().port}`));
}
