// No YouTube script, image, connection or iframe is loaded before a click.
for (const button of document.querySelectorAll('[data-play-mission]')) {
  button.addEventListener('click', () => {
    const frame = document.createElement('iframe');
    frame.title = 'SRCA inspirational documentary';
    frame.src = 'https://www.youtube-nocookie.com/embed/SdPi1J95JD0?autoplay=1&playsinline=1&rel=0';
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true;
    // YouTube requires an origin referrer. Do not change staff form policy.
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    button.parentElement.replaceChildren(frame);
    frame.focus();
  }, { once: true });
}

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
    form.querySelector('[role="status"]').textContent = 'You have not been subscribed. Please use the contact form to request updates.';
  });
}

// The inquiry form saves to SRCA's CRM. Sent in the background so the page
// doesn't reload; the server sends a confirmation email.
const inquiryForm = document.querySelector('[data-inquiry-form]');
if (inquiryForm) {
  const status = inquiryForm.querySelector('[role="status"]');
  const button = inquiryForm.querySelector('button[type="submit"]');
  const contact = document.querySelector('[data-contact-content]');
  const confirmation = document.querySelector('[data-inquiry-success]');
  inquiryForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;

    const data = new URLSearchParams(new FormData(inquiryForm));
    data.set('sourcePage', window.location.pathname);
    button.disabled = true;
    status.textContent = 'Sending…';
    try {
      const response = await fetch(inquiryForm.action, { method: 'POST', headers: { Accept: 'application/json' }, body: data });
      const result = await response.json();
      if (response.ok && result.ok) {
        inquiryForm.reset();
        contact.hidden = true;
        confirmation.hidden = false;
        confirmation.querySelector('h1').focus();
        return;
      }
      status.textContent = result.errors.join(' ');
    } catch {
      status.textContent = 'We couldn’t send your message. Please check your connection and try again.';
    }
    button.disabled = false;
  });
}

const donationForm = document.querySelector('[data-donation-form]');
if (donationForm) {
  const customAmount = donationForm.querySelector('[name="customAmount"]');
  const amountChoices = donationForm.querySelectorAll('[name="amount"]');
  const status = donationForm.querySelector('[role="status"]');
  if (new URLSearchParams(window.location.search).get('cancelled')) status.textContent = 'Your donation was cancelled. Nothing was charged.';
  customAmount.addEventListener('input', () => {
    if (customAmount.value) amountChoices.forEach(choice => { choice.checked = false; });
  });
  amountChoices.forEach(choice => choice.addEventListener('change', () => { customAmount.value = ''; }));
  // Starts checkout on the server, then goes to the payment page it returns
  // (Stripe's, or the labelled demo checkout until Stripe is connected).
  donationForm.addEventListener('submit', async event => {
    event.preventDefault();
    const amount = customAmount.value || donationForm.querySelector('[name="amount"]:checked')?.value;
    if (!amount || Number(amount) <= 0) {
      status.textContent = 'Please choose or enter a donation amount.';
      customAmount.focus();
      return;
    }
    const button = donationForm.querySelector('button[type="submit"]');
    button.disabled = true;
    status.textContent = 'Opening secure checkout…';
    try {
      const response = await fetch(donationForm.action, { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams(new FormData(donationForm)) });
      const result = await response.json();
      if (result.ok) return window.location.assign(result.url);
      status.textContent = result.errors.join(' ');
    } catch {
      status.textContent = 'We couldn’t reach the payment service. Please check your connection and try again.';
    }
    button.disabled = false;
  });
}

// Presentation is enabled by server-rendered markup, never by a URL flag.
const presentationForm = document.querySelector('[data-presentation-form]');
if (presentationForm) {
  const custom = presentationForm.querySelector('[name="customAmount"]');
  const choices = presentationForm.querySelectorAll('[name="amount"]');
  custom.addEventListener('input', () => { if (custom.value) choices.forEach(c => { c.checked = false; }); });
  choices.forEach(c => c.addEventListener('change', () => { custom.value = ''; }));
}
const donationQuery = new URLSearchParams(window.location.search);
const sendDonationAction = (action, body) => fetch('/api/public/donations/' + action, {
  method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  body: JSON.stringify(body), cache: 'no-store', keepalive: true,
});
if (donationForm) {
  const ref = donationForm.querySelector('[name="ref"]')?.value;
  if (ref) sendDonationAction('visit', { ref }).catch(() => {});
}
const shareCard = document.querySelector('#share-card');
const checkDonation = document.querySelector('#check-donation');
let shareReady = false;
if (shareCard?.dataset.presentation === 'true') {
  setupPassItForward({ referralUrl: window.location.origin + '/donate', presentation: true });
  playConfetti();
} else if (checkDonation) {
  const check = async () => {
    checkDonation.disabled = true;
    const status = document.querySelector('#donation-status');
    const session_id = donationQuery.get('session_id');
    const demo_token = donationQuery.get('demo_token');
    try {
      if (!session_id && !demo_token) throw new Error('missing');
      const response = await sendDonationAction('status', { session_id, demo_token });
      if (!response.ok) throw new Error('unconfirmed');
      const data = await response.json();
      if (!data.ok || data.status !== 'paid') {
        document.querySelector('#donation-heading').textContent = data.status === 'refunded' ? 'Donation refunded' : 'Payment not confirmed';
        status.textContent = data.status === 'refunded' ? 'This donation has been refunded.' : 'We have not confirmed a payment. You can check again shortly.';
        shareCard.hidden = true;
        return;
      }
      document.querySelector('#donation-heading').textContent = data.isTest ? (data.isDemo ? 'Demo gift recorded — no money charged' : 'Sandbox payment confirmed — no real money') : 'Thank You for Making a Difference';
      status.textContent = data.isTest ? 'This is a test gift, excluded from real donation totals.' : 'SRCA has received payment confirmation. Thank you for supporting our work.';
      checkDonation.hidden = true;
      // Show the server-verified amount and donor name (never anything the
      // browser supplied). These are only ever revealed for a paid donation.
      const detail = document.querySelector('#thanks-detail');
      if (detail && data.amountCents) {
        const amount = document.querySelector('#thanks-amount');
        if (amount) amount.textContent = '$' + (data.amountCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (data.frequency === 'monthly' ? ' each month' : '');
        const name = document.querySelector('#thanks-name');
        if (name) name.textContent = data.donorName ? data.donorName + ', thank you for making a difference.' : 'Thank you for making a difference.';
        detail.hidden = false;
      }
      setupPassItForward(data);
      if (data.celebration) playConfetti();
    } catch {
      status.textContent = 'We could not confirm a payment yet. Please check again shortly or contact SRCA.';
      shareCard.hidden = true;
    } finally { checkDonation.disabled = false; }
  };
  checkDonation.addEventListener('click', check);
  check();
}
function setupPassItForward(data) {
  if (!data.referralUrl || shareReady) return;
  shareReady = true;
  shareCard.hidden = false;
  const shareUrl = data.referralUrl;
  const caption = data.presentation ? 'Explore SRCA and its work in the Solomon Islands.'
    : data.isTest ? "I tried SRCA's sandbox giving experience. Learn about its work in the Solomon Islands."
    : 'I just supported SRCA and its work helping communities across the Solomon Islands. Join me in making a difference!';
  const meta = document.querySelector('#share-meta');
  document.querySelectorAll('[data-share]').forEach(button => button.addEventListener('click', async () => {
    const kind = button.dataset.share;
    if (data.token && !data.presentation) sendDonationAction('share', { ref: data.token, platform: kind }).catch(() => {});
    if (kind === 'facebook') window.open('https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(shareUrl), '_blank', 'noopener,noreferrer');
    if (kind === 'x') window.open('https://twitter.com/intent/tweet?text=' + encodeURIComponent(caption + ' ' + shareUrl), '_blank', 'noopener,noreferrer');
    if (kind === 'instagram') {
      try {
        await navigator.clipboard.writeText(caption + ' ' + shareUrl);
        meta.textContent = 'Caption and link copied. Open Instagram and paste them into a new post.';
      } catch { meta.textContent = 'Copy this caption and link to share on Instagram: ' + caption + ' ' + shareUrl; }
    } else if (kind === 'copylink') {
      try {
        await navigator.clipboard.writeText(shareUrl);
        meta.textContent = 'Your link is copied — share it anywhere.';
      } catch { meta.textContent = 'Copy this link to share: ' + shareUrl; }
    }
  }));
}

// Brief celebration, respecting reduced-motion preferences.
function playConfetti() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#214B3B', '#C6A15D', '#F4EBDD', '#3e7d68', '#D7B46A'];
  for (let i = 0; i < 60; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.setAttribute('aria-hidden', 'true');
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[Math.floor(Math.random() * colors.length)];
    piece.style.animationDuration = `${1.2 + Math.random() * 1.2}s`;
    piece.style.setProperty('--drift', `${Math.random() * 160 - 80}px`);
    shareCard.appendChild(piece);
    setTimeout(() => piece.remove(), 3000);
  }
}

/* ── Impact map ────────────────────────────────────────────────────────────
   Self-contained SVG map of the Solomon Islands. No tile server, no external
   libraries and no third-party requests: the coastline comes from the
   self-hosted /solomon-islands.geojson (geoBoundaries SLB ADM2, SINSO/OCHA,
   CC BY 3.0 IGO — grouped by province and simplified) and is projected here.

   Projection: equirectangular with a standard parallel of 8.5°S (longitude is
   scaled by cos 8.5° so shapes and distances are true near the archipelago).
   Temotu Province lies ~400 km east of Makira, so it is drawn in an inset at
   reduced scale, as printed atlases do. Markers use the SAME projection as
   the land, so pins land on the right coastline.

   Reads approved, non-demo snapshots from /api/public/results. Empty or
   unavailable responses never become sample impact. */
(function () {
  const mapBoard = document.querySelector('[data-impact-map]');
  if (!mapBoard || !window.SVGElement || !document.createElementNS) return;

  const NS = 'http://www.w3.org/2000/svg';
  const el = (name, props, text) => {
    const node = document.createElementNS(NS, name);
    for (const k in props) node.setAttribute(k, props[k]);
    if (text != null) node.textContent = text;
    return node;
  };
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // ── Projection ──────────────────────────────────────────────────────────
  const K = Math.cos(8.5 * Math.PI / 180);
  const MAIN = { west: 155.25, east: 163.3, north: -4.9, south: -12.05 };
  const S = 1000 / ((MAIN.east - MAIN.west) * K);           // viewBox units per degree of latitude
  const VW = 1000, VH = Math.round((MAIN.north - MAIN.south) * S);
  const INSET = { west: 165.55, east: 170.05, north: -9.6, south: -12.45, x: 706, y: 18, w: 276, title: 34 };
  INSET.s = (INSET.w - 20) / ((INSET.east - INSET.west) * K);
  INSET.h = INSET.title + (INSET.north - INSET.south) * INSET.s + 30; // + footer row (scale + note)
  const inInset = lon => lon > 164.5;
  const proj = (lat, lon) => inInset(lon)
    ? { x: INSET.x + 10 + (lon - INSET.west) * K * INSET.s, y: INSET.y + INSET.title + (INSET.north - lat) * INSET.s }
    : { x: (lon - MAIN.west) * K * S, y: (MAIN.north - lat) * S };

  const ringPath = ring => 'M' + ring.map(([lon, lat]) => { const p = proj(lat, lon); return p.x.toFixed(1) + ',' + p.y.toFixed(1); }).join('L') + 'Z';
  const featurePath = geometry => {
    const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : geometry.type === 'Polygon' ? [geometry.coordinates] : [];
    return polygons.map(rings => rings.map(ringPath).join('')).join('');
  };
  // Province names differ slightly between sources; compare a normalised key.
  const provinceKey = name => {
    const key = String(name || '').toLowerCase().replace(/province|&|\band\b/g, '').replace(/[^a-z]/g, '');
    return ({ santaisabel: 'isabel', capitalterritory: 'honiara', capitalterritoryhoniara: 'honiara', honiaracity: 'honiara', rennellbellona: 'rennellbellona' })[key] || key;
  };

  // Hand-placed cartographic labels (label anchors only; geometry is data).
  const LABELS = [
    { t: 'Choiseul', lat: -6.42, lon: 156.95 },
    { t: 'Santa Isabel', lat: -7.38, lon: 159.5 },
    { t: 'New Georgia', lat: -8.98, lon: 157.55 },
    { t: 'Guadalcanal', lat: -10.2, lon: 160.2 },
    { t: 'Malaita', lat: -8.55, lon: 161.35, a: 'start' },
    { t: 'Makira', lat: -11.12, lon: 161.85 },
    { t: 'Rennell & Bellona', lat: -11.62, lon: 160.78, a: 'start' },
    { t: 'Ontong Java', lat: -5.82, lon: 159.6, minor: true },
    { t: 'Shortland Is.', lat: -7.32, lon: 155.85, minor: true },
    { t: 'Nggela', lat: -8.78, lon: 160.15, minor: true },
    { t: 'Santa Cruz Is.', lat: -10.72, lon: 167.25, minor: true, a: 'start' },
    { t: 'Tikopia', lat: -12.02, lon: 168.8, minor: true },
    { t: 'Solomon Sea', lat: -10.6, lon: 157.3, sea: true },
    { t: 'Pacific Ocean', lat: -5.6, lon: 157.0, sea: true },
  ];

  // ── Placeholder data & images ───────────────────────────────────────────
  // EDITABLE SAMPLE content (not verified real-world SRCA records), used when
  // the API isn't reachable (e.g. the standalone preview runs without the
  // admin backend). Replace with client-verified values + photos.
  const PHOTO = {
    'Education': '/schoolhouse.jpg',
    'Basic human needs': '/village-water.jpg',
    'Food support': '/coast.png',
    'Job creation': '/agriculture.jpg',
  };
  const photoFor = item => item.photo || PHOTO[item.pillar] || PHOTO['Job creation'] || '/coast.png';
  const typeName = item => item.kind === 'project' ? 'Project' : 'Business';


  const when = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' }) : ''; };
  const num = value => value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  const started = iso => { const d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString('en', { year: 'numeric', month: 'long' }) : ''; };
  const plural = (n, word, many) => `${n} ${n === 1 ? word : many || word + 's'}`;

  const fetchJson = async (url, ms) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json, application/geo+json' }, signal: controller.signal });
      return response.ok ? await response.json() : null;
    } catch { return null; } finally { clearTimeout(timer); }
  };
  async function loadData() {
    const body = await fetchJson('/api/public/results', 5000);
    const valid = body && !body.sample && Array.isArray(body.businesses);
    const live = document.querySelector('[data-live-impact]');
    if (live) {
      if (!valid || !body.businesses.length) live.textContent = !valid ? 'Live results temporarily unavailable.' : 'No approved reports yet.';
      else live.innerHTML = `<h3>Live reporting</h3><dl class="impact-live-counts"><div><dt>Businesses reporting</dt><dd>${esc(body.businessesReporting)}</dd></div><div><dt>Employee positions</dt><dd>${esc(body.peopleEmployed)}</dd></div></dl><p>Latest approval: ${esc(when(body.asOf) || 'date unavailable')}.</p><p class="impact-report-note">Latest approved reports only. Positions are not unique people, and reporting months may differ. Beneficiaries are not summed across reports.</p>`;
    }
    return valid ? body : { businesses: [], projects: [], unavailable: true };
  }

  (async () => {
    const [data, land] = await Promise.all([loadData(), fetchJson('/solomon-islands.geojson', 10000)]);
    const all = []
      .concat((data.businesses || []).map(b => ({ ...b, kind: 'business' })))
      .concat((data.projects || []).map(p => ({ ...p, kind: 'project' })));
    const markers = all
      .filter(m => num(m.latitude) != null && num(m.longitude) != null)
      .map(m => ({ ...m, latitude: num(m.latitude), longitude: num(m.longitude) }))
      .sort((a, b) => a.longitude - b.longitude || b.latitude - a.latitude); // west→east tab order
    const haveMarkers = markers.length > 0;
    const businessCount = markers.filter(m => m.kind === 'business').length;
    const projectCount = markers.filter(m => m.kind === 'project').length;
    const isSample = false; // Only eligible live records are rendered.

    // ── SVG scaffold ──────────────────────────────────────────────────────
    const svg = el('svg', { class: 'map-svg', viewBox: `0 0 ${VW} ${VH}`, role: 'group', 'aria-labelledby': 'impact-map-title', preserveAspectRatio: 'xMidYMid meet' });
    svg.appendChild(el('title', { id: 'impact-map-title' }, `Map of the Solomon Islands showing ${plural(businessCount, 'SRCA-supported business', 'SRCA-supported businesses')} and ${plural(projectCount, 'project')}. Use Tab to move between markers and Enter to see details.`));
    svg.appendChild(el('rect', { x: 0, y: 0, width: VW, height: VH, class: 'map-sea' }));

    // Graticule every 2° with edge labels.
    const grid = el('g', { class: 'map-graticule', 'aria-hidden': 'true' });
    const gridLabels = el('g', { class: 'map-grid-labels', 'aria-hidden': 'true' });
    for (let lon = 156; lon <= 162; lon += 2) {
      const x = proj(-8, lon).x;
      grid.appendChild(el('line', { x1: x, y1: 0, x2: x, y2: VH }));
      gridLabels.appendChild(el('text', { x: x + 4, y: VH - 8, 'data-size': 10 }, `${lon}°E`));
    }
    for (let lat = -6; lat >= -10; lat -= 2) {
      const y = proj(lat, 158).y;
      grid.appendChild(el('line', { x1: 0, y1: y, x2: VW, y2: y }));
      gridLabels.appendChild(el('text', { x: 6, y: y - 4, 'data-size': 10 }, `${-lat}°S`));
    }
    svg.append(grid, gridLabels);

    // Temotu inset frame, drawn over the graticule and under the land.
    const insetFrame = el('g', { class: 'map-inset', 'aria-hidden': 'true' });
    insetFrame.appendChild(el('rect', { x: INSET.x, y: INSET.y, width: INSET.w, height: INSET.h, rx: 6 }));
    insetFrame.appendChild(el('text', { x: INSET.x + 12, y: INSET.y + 22, class: 'map-inset-title', 'data-size': 11 }, 'Temotu Province (inset)'));
    insetFrame.appendChild(el('text', { x: INSET.x + INSET.w - 10, y: INSET.y + INSET.h - 12, 'text-anchor': 'end', class: 'map-inset-note', 'data-size': 9.5 }, '≈400 km east of Makira'));
    const insetKm = (100 / 111.32) * INSET.s;
    insetFrame.appendChild(el('rect', { x: INSET.x + 12, y: INSET.y + INSET.h - 16, width: insetKm, height: 4, class: 'map-scale-dark' }));
    insetFrame.appendChild(el('text', { x: INSET.x + 12, y: INSET.y + INSET.h - 21, class: 'map-inset-note', 'data-size': 9.5 }, '100 km'));
    svg.appendChild(insetFrame);

    // Land: an outline layer underneath, then the fill layer with a hairline
    // of the same colour so internal constituency seams disappear.
    const provincePaths = new Map();
    let landOk = false;
    if (land && Array.isArray(land.features)) {
      const coast = el('g', { class: 'map-coast', 'aria-hidden': 'true' });
      const fill = el('g', { class: 'map-land', 'aria-hidden': 'true' });
      for (const feature of land.features) {
        if (!feature || !feature.geometry) continue;
        const d = featurePath(feature.geometry);
        if (!d) continue;
        const name = feature.properties && feature.properties.province;
        coast.appendChild(el('path', { d, 'fill-rule': 'evenodd' }));
        const path = el('path', { d, 'fill-rule': 'evenodd', class: 'map-province', 'data-province': name || '' });
        fill.appendChild(path);
        const key = provinceKey(name);
        provincePaths.set(key, (provincePaths.get(key) || []).concat(path));
      }
      svg.append(coast, fill);
      landOk = coast.childNodes.length > 0;
    }

    // Labels (sized in screen pixels on every layout pass).
    const labels = el('g', { class: 'map-labels', 'aria-hidden': 'true' });
    for (const label of LABELS) {
      const p = proj(label.lat, label.lon);
      labels.appendChild(el('text', { x: p.x, y: p.y, 'text-anchor': label.a || 'middle', class: `map-label${label.minor ? ' map-label--minor' : ''}${label.sea ? ' map-label--sea' : ''}`, 'data-size': label.sea ? 12 : label.minor ? 10.5 : 13 }, label.t));
    }
    // Honiara: capital dot; its label is offset in screen pixels in layout().
    const honiara = proj(-9.433, 159.95);
    const capitalDot = el('circle', { cx: honiara.x, cy: honiara.y, r: 3, class: 'map-capital-dot', 'aria-hidden': 'true' });
    const capitalLabel = el('text', { x: honiara.x, y: honiara.y, class: 'map-label map-label--capital', 'data-size': 11.5 }, 'Honiara');
    labels.append(capitalDot, capitalLabel);
    svg.appendChild(labels);

    // Scale bar: 100 km is true to scale in the main frame.
    const kmUnits = (100 / 111.32) * S;
    const scale = el('g', { class: 'map-scale', 'aria-hidden': 'true' });
    const sx = 28, sy = VH - 44;
    scale.appendChild(el('rect', { x: sx, y: sy, width: kmUnits / 2, height: 5, class: 'map-scale-dark' }));
    scale.appendChild(el('rect', { x: sx + kmUnits / 2, y: sy, width: kmUnits / 2, height: 5, class: 'map-scale-light' }));
    scale.appendChild(el('text', { x: sx, y: sy - 6, 'data-size': 10 }, '0'));
    scale.appendChild(el('text', { x: sx + kmUnits, y: sy - 6, 'text-anchor': 'end', 'data-size': 10 }, '100 km'));
    svg.appendChild(scale);

    const markerGroup = el('g', { class: 'map-markers' });
    svg.appendChild(markerGroup);

    // ── Side panel: legend + live details ─────────────────────────────────
    const detail = document.createElement('div');
    detail.className = 'map-detail';
    detail.setAttribute('role', 'region');
    detail.setAttribute('aria-label', 'Selected location details');
    detail.setAttribute('aria-live', 'polite');
    const legend = document.createElement('div');
    legend.className = 'map-legend';
    legend.innerHTML =
      (isSample ? '<p class="map-sample-badge">Sample data — not verified SRCA records</p>' : '') +
      `<p class="map-legend-line"><span class="map-pin-sample map-pin-sample--business" aria-hidden="true"></span>Business — an SRCA-supported enterprise</p>` +
      `<p class="map-legend-line"><span class="map-pin-sample map-pin-sample--project" aria-hidden="true"></span>Project — a program such as clean water or school support</p>` +
      (haveMarkers ? `<p class="map-asof"><strong>${plural(businessCount, 'business', 'businesses')}</strong> · <strong>${plural(projectCount, 'project')}</strong>. Data as of ${when(data.asOf) || 'latest reporting'}.</p>` : '');

    const figure = document.createElement('figure');
    figure.className = 'map-figure';
    const caption = document.createElement('figcaption');
    caption.className = 'map-credit';
    caption.textContent = landOk
      ? 'Coastlines: Solomon Islands National Statistics Office & UN OCHA, via geoBoundaries (CC BY 3.0 IGO), simplified. Temotu is approximately 400 km east of Makira and is shown in an inset at reduced scale.'
      : 'The coastline layer could not be loaded; marker positions are still shown.';
    figure.append(svg, caption);
    const side = document.createElement('div');
    side.className = 'map-side';
    side.append(legend, detail);
    mapBoard.innerHTML = '';
    mapBoard.append(figure, side);

    // ── Marker selection ──────────────────────────────────────────────────
    let selected = null;
    const renderDetail = m => {
      if (!m) {
        detail.innerHTML = `<p class="map-detail-hint">Select a marker to see details.${isSample ? ' Sample data is shown until verified records are added.' : ''}</p>`;
        return;
      }
      const isB = m.kind === 'business';
      detail.innerHTML =
        `<div class="map-detail-photo"><img src="${esc(photoFor(m))}" alt="Representative photo for ${esc(m.name)}" loading="lazy"></div>` +
        `<p class="map-detail-kind map-detail-kind--${isB ? 'business' : 'project'}">${typeName(m)}</p>` +
        `<h3>${esc(m.name)}</h3>` +
        `<dl class="map-detail-list">` +
        `<div><dt>Province</dt><dd>${esc(m.province || '—')}</dd></div>` +
        `<div><dt>Pillar</dt><dd>${esc(m.pillar || '—')}</dd></div>` +
        (isB ? `<div><dt>People employed</dt><dd>${num(m.employees) ?? '—'}</dd></div>` : '') +
        (isB ? `<div><dt>Reporting month</dt><dd>${esc(m.month || '—')}</dd></div>` : '') +
        (m.startDate ? `<div><dt>Started</dt><dd>${started(m.startDate) || '—'}</dd></div>` : '') +
        `</dl>` +
        `<p class="map-detail-asof">${typeName(m)} — ${isSample ? 'sample' : 'approved-entry'} data as of ${when(data.asOf) || 'latest reporting'}.</p>` +
        `<p class="map-detail-photo-note">Illustrative image; not a photo of this business.</p>`;
    };
    const select = (m, node) => {
      if (selected) {
        selected.node.classList.remove('selected');
        selected.node.setAttribute('aria-pressed', 'false');
      }
      for (const paths of provincePaths.values()) paths.forEach(path => path.classList.remove('is-active'));
      selected = { node, m };
      node.classList.add('selected');
      node.setAttribute('aria-pressed', 'true');
      (provincePaths.get(provinceKey(m.province)) || []).forEach(path => path.classList.add('is-active'));
      renderDetail(m);
    };

    // Markers are drawn in screen pixels (scaled by `unit`) so they stay
    // tappable on phones; markers that would overlap are fanned out around
    // their shared spot with a leader line back to the true location.
    const nodes = markers.map(m => {
      const isB = m.kind === 'business';
      const p = proj(m.latitude, m.longitude);
      const group = el('g', { class: `map-marker-btn ${isB ? 'map-marker-business' : 'map-marker-project'}`, tabindex: '0', role: 'button', 'aria-pressed': 'false', 'aria-label': `${typeName(m)}: ${m.name}, ${m.province || 'Solomon Islands'}. Select for details.` });
      const leader = el('line', { x1: 0, y1: 0, x2: 0, y2: 0, class: 'map-leader', 'aria-hidden': 'true' });
      const anchor = el('circle', { cx: 0, cy: 0, r: 3.2, class: 'map-anchor', 'aria-hidden': 'true' });
      const pin = el('g', { 'aria-hidden': 'true' });
      pin.appendChild(el('circle', { r: 17, class: 'map-marker-hit' }));
      pin.appendChild(el('circle', { r: 13, class: 'map-focus-ring' }));
      if (isB) {
        pin.appendChild(el('circle', { r: 8.5, class: 'map-pin-ring' }));
        pin.appendChild(el('circle', { r: 5, class: 'map-pin-core' }));
      } else {
        pin.appendChild(el('rect', { x: -8, y: -8, width: 16, height: 16, rx: 3, class: 'map-sq-ring' }));
        pin.appendChild(el('rect', { x: -4, y: -4, width: 8, height: 8, rx: 1.5, class: 'map-sq-core' }));
      }
      group.append(leader, anchor, pin);
      group.addEventListener('click', () => select(m, group));
      group.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(m, group); }
      });
      markerGroup.appendChild(group);
      return { m, p, group, leader, anchor, pin };
    });

    let lastWidth = 0;
    const layout = () => {
      const width = svg.getBoundingClientRect().width;
      if (!width || width === lastWidth) return;
      lastWidth = width;
      const unit = VW / width; // viewBox units per CSS pixel
      for (const text of svg.querySelectorAll('text[data-size]')) {
        // Fixed inset geometry must not receive unbounded screen-size text.
        const inInset = !!text.closest('.map-inset');
        const compactTitle = width < 520 && text.classList.contains('map-inset-title');
        const factor = inInset && !compactTitle ? Math.min(Math.max(unit, 0.9), 1.35) : Math.max(unit, 0.9);
        text.setAttribute('font-size', (Number(text.getAttribute('data-size')) * factor).toFixed(1));
      }
      // On compact maps show a short inset title; geographic detail remains in the caption.
      insetFrame.querySelector('.map-inset-title').textContent = width < 520 ? 'Temotu' : 'Temotu Province (inset)';
      insetFrame.querySelector('.map-inset-note').style.display = width < 520 ? 'none' : '';
      // A single scale label avoids the two labels colliding as the bar shrinks.
      scale.querySelector('text').style.display = width < 520 ? 'none' : '';
      svg.classList.toggle('map-svg--compact', width < 520);
      capitalDot.setAttribute('r', (3.5 * unit).toFixed(1));
      capitalLabel.setAttribute('x', (honiara.x + 10 * unit).toFixed(1));
      capitalLabel.setAttribute('y', (honiara.y + 4 * unit).toFixed(1));
      // Keep geographic labels inside the SVG, not merely inside the page viewport.
      for (const text of labels.querySelectorAll('text')) {
        if (getComputedStyle(text).display === 'none') continue;
        const box = text.getBBox();
        const padding = 8 * unit;
        const shift = box.x < padding ? padding - box.x : Math.min(0, VW - padding - box.x - box.width);
        text.setAttribute('transform', `translate(${shift.toFixed(1)} 0)`);
      }
      // Cluster markers closer than ~28px, then fan each cluster out on an
      // arc to the north (open sea for most coastal towns, e.g. Honiara).
      const clusters = [];
      for (const n of nodes) {
        const near = clusters.find(c => Math.hypot(c[0].p.x - n.p.x, c[0].p.y - n.p.y) / unit < 28);
        if (near) near.push(n); else clusters.push([n]);
      }
      for (const cluster of clusters) {
        const cx = cluster.reduce((sum, n) => sum + n.p.x, 0) / cluster.length;
        const cy = cluster.reduce((sum, n) => sum + n.p.y, 0) / cluster.length;
        const radius = cluster.length > 1 ? Math.max(34, cluster.length * 12) : 0;
        const spread = Math.min(Math.PI * 1.3, (cluster.length - 1) * 0.85);
        cluster.forEach((n, i) => {
          const angle = -Math.PI / 2 + (cluster.length > 1 ? -spread / 2 + (i * spread) / (cluster.length - 1) : 0);
          // pin offset (px) relative to the marker's true location
          const ox = radius ? (cx - n.p.x) / unit + radius * Math.cos(angle) : 0;
          const oy = radius ? (cy - n.p.y) / unit + radius * Math.sin(angle) : 0;
          n.group.setAttribute('transform', `translate(${n.p.x.toFixed(1)} ${n.p.y.toFixed(1)}) scale(${unit.toFixed(3)})`);
          n.pin.setAttribute('transform', `translate(${ox.toFixed(1)} ${oy.toFixed(1)})`);
          n.leader.setAttribute('x2', ox.toFixed(1));
          n.leader.setAttribute('y2', oy.toFixed(1));
          n.leader.style.display = n.anchor.style.display = radius ? '' : 'none';
        });
      }
    };
    layout();
    if (document.fonts) document.fonts.ready.then(() => { lastWidth = 0; layout(); });
    if (window.ResizeObserver) new ResizeObserver(layout).observe(svg);
    else window.addEventListener('resize', layout);

    if (haveMarkers) renderDetail(null);
    else detail.innerHTML = '<p class="map-detail-hint">No location data is available yet, but our work reaches communities across the Solomon Islands.</p>';
  })();
})();
