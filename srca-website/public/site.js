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

/* ── Impact map ────────────────────────────────────────────────────────────
   Self-contained SVG map of the Solomon Islands. No tile server, no external
   libs: the archipelago is drawn locally and markers are projected from
   lat/long onto the SVG viewBox. It reads /api/public/results and silently
   falls back to bundled sample data so the map always renders.

   It shows BOTH SRCA-supported businesses (round pins) and projects such as
   WASH stations or school-fee support (square pins). Each marker opens a
   details panel with a representative photo and details. Placeholder photo
   and location data below are clearly EDITABLE SAMPLE data, not verified
   real-world SRCA records — replace with client-verified values. */
(function () {
  const mapBoard = document.querySelector('[data-impact-map]');
  if (!mapBoard || !window.SVGElement || !document.createElementNS) return;

  const NS = 'http://www.w3.org/2000/svg';
  const el = (name, props) => {
    const node = document.createElementNS(NS, name);
    for (const k in props) node.setAttribute(k, props[k]);
    return node;
  };
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]);

  // Projection: map lon/lat into a 1000x560 viewBox as percentages of width/height.
  const VW = 1000, VH = 560;
  const LON = { min: 154, max: 173 }, LAT = { min: -13, max: -5 };
  const proj = (lat, lon) => ({
    x: ((lon - LON.min) / (LON.max - LON.min)) * VW,
    y: ((LAT.max - lat) / (LAT.max - LAT.min)) * VH,
  });

  // Rough archipelago: each entry is an island drawn as a rotated blob.
  const ISLANDS = [
    { lat: -7.6, lng: 156.2, w: .7,  h: 1.3, rot: -20 }, // Shortlands / Vella Lavella
    { lat: -7.0, lng: 157.2, w: 1.9, h: .8,  rot: 0  },  // Choiseul
    { lat: -7.6, lng: 156.9, w: .5,  h: .7,  rot: 0  },  // Kolombangara
    { lat: -8.0, lng: 157.4, w: .8,  h: 1.1, rot: 30 },  // New Georgia
    { lat: -8.2, lng: 159.0, w: 1.6, h: .8,  rot: 10 },  // Santa Isabel
    { lat: -9.1, lng: 160.0, w: .4,  h: .4,  rot: 0  },  // Savo
    { lat: -9.1, lng: 160.3, w: .9,  h: .4,  rot: -15 }, // Florida (Nggela)
    { lat: -9.6, lng: 160.0, w: 1.4, h: 1.0, rot: 0  },  // Guadalcanal
    { lat: -8.9, lng: 161.0, w: .9,  h: 1.7, rot: 5  },  // Malaita
    { lat: -9.8, lng: 161.95,w: .4,  h: .5,  rot: 0  },  // Ulawa
    { lat: -10.5,lng: 161.9, w: .6,  h: 1.2, rot: 10 },  // Makira
    { lat: -11.6,lng: 160.1, w: .7,  h: 1.0, rot: 0  },  // Rennell
    { lat: -10.7,lng: 166.0, w: 1.1, h: 1.2, rot: -10 }, // Nendo (Temotu)
    { lat: -10.2,lng: 166.4, w: .8,  h: .7,  rot: 10 },  // Reef Islands
    { lat: -12.3,lng: 168.8, w: 1.5, h: .6,  rot: 0  },  // Tikopia
  ];

  // ── Placeholder data & images ──────────────────────────────────────────
  // EDITABLE SAMPLE content (not verified real-world SRCA records), used when
  // the API isn't reachable (e.g. the standalone preview on port 3000 runs
  // without the admin backend). Replace with client-verified values + photos.
  // Representative photos: self-hosted site assets stand in until real photos
  // are supplied. Each is labelled "Representative photo" in the panel.
  const kindOf = (bucket) => bucket === 'projects' ? 'project' : 'business';
  const PHOTO = {
    'Education': '/schoolhouse.jpg',
    'Basic human needs': '/village-water.jpg',
    'Food support': '/coast.png',
    'Job creation': '/agriculture.jpg',
  };
  const photoFor = (item) => item.photo || PHOTO[item.pillar] || PHOTO['Job creation'] || '/coast.png';
  const typeName = item => item.kind === 'project' ? 'Project' : 'Business';

  const FALLBACK = {
    asOf: '2026-11-01T00:00:00.000Z',
    peopleEmployed: 26,
    activeBusinesses: 5,
    businessesReporting: 5,
    businesses: [ // sample businesses (SRCA job-creation model)
      { kind: 'business', name: 'Café & shave ice shop', province: 'Honiara', pillar: 'Job creation', startDate: '2026-01-15', latitude: -9.450, longitude: 160.05, employees: 5,  monthlyRevenueSbd: 8200,  month: '2026-10', photo: '/agriculture.jpg' },
      { kind: 'business', name: 'Farming & gardens', province: 'Malaita', pillar: 'Job creation', startDate: '2026-02-01', latitude: -9.000, longitude: 161.10, employees: 13, monthlyRevenueSbd: 6000,  month: '2026-10', photo: '/coast.png' },
      { kind: 'business', name: 'Micro-enterprise loans', province: 'Honiara', pillar: 'Job creation', startDate: '2025-05-01', latitude: -9.433, longitude: 159.95, employees: 8,  monthlyRevenueSbd: 12000, month: '2026-10', photo: '/agriculture.jpg' },
    ],
    projects: [ // sample projects (education + WASH), distinct from businesses
      { kind: 'project', name: 'School-fee support', province: 'Honiara', pillar: 'Education', startDate: '2025-01-01', latitude: -9.42, longitude: 159.94, photo: '/schoolhouse.jpg' },
      { kind: 'project', name: 'Clean water & WASH stations', province: 'Western', pillar: 'Basic human needs', startDate: '2025-03-01', latitude: -8.0, longitude: 157.4, photo: '/village-water.jpg' },
      { kind: 'project', name: 'Food support network', province: 'Malaita', pillar: 'Basic human needs', startDate: '2025-06-01', latitude: -8.9, longitude: 161.0, photo: '/coast.png' },
    ],
  };

  const money = value => new Intl.NumberFormat('en', { style: 'currency', currency: 'SBD', maximumFractionDigits: 0 }).format(value || 0);
  const when = iso => iso ? new Date(iso).toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
  const num = value => Number.isFinite(Number(value)) ? Number(value) : null;
  const started = iso => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('en', { year: 'numeric', month: 'long' });
  };

  async function loadData() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch('/api/public/results', { headers: { Accept: 'application/json' }, signal: controller.signal });
      clearTimeout(timer);
      if (!response.ok) return FALLBACK;
      const body = await response.json();
      const hasAny = (body && Array.isArray(body.businesses) && body.businesses.length) ||
                     (body && Array.isArray(body.projects) && body.projects.length);
      return hasAny ? body : FALLBACK;
    } catch {
      return FALLBACK;
    }
  }

  (async () => {
    const data = await loadData();
    // Merge both kinds into one list, tagging each for the legend + marker style.
    const all = []
      .concat((data.businesses || []).map(b => ({ ...b, kind: 'business' })))
      .concat((data.projects || []).map(p => ({ ...p, kind: 'project' })));
    const markers = all.filter(m => m.latitude != null && m.longitude != null);
    const haveMarkers = markers.length > 0;
    const businessCount = markers.filter(m => m.kind === 'business').length;
    const projectCount = markers.filter(m => m.kind === 'project').length;

    // ── SVG: sea + islands ────────────────────────────────────────────────
    const svg = el('svg', { class: 'map-svg', viewBox: `0 0 ${VW} ${VH}`, role: 'img', 'aria-label': 'Stylised map of the Solomon Islands showing where SRCA works', preserveAspectRatio: 'xMidYMid meet' });
    svg.appendChild(el('rect', { x: 0, y: 0, width: VW, height: VH, rx: 12, class: 'map-sea' }));
    const markerGroup = el('g', { class: 'map-markers' });
    for (const island of ISLANDS) {
      const c = proj(island.lat, island.lng);
      svg.appendChild(el('ellipse', {
        cx: c.x, cy: c.y,
        rx: (island.w / (LON.max - LON.min)) * VW * .5,
        ry: (island.h / (LAT.max - LAT.min)) * VH * .5,
        transform: `rotate(${island.rot || 0} ${c.x} ${c.y})`,
        class: 'map-island',
      }));
    }
    svg.appendChild(markerGroup);

    // ── Side panel: explanation + live details ────────────────────────────
    const detail = document.createElement('div');
    detail.className = 'map-detail';
    detail.setAttribute('role', 'region');
    detail.setAttribute('aria-live', 'polite');
    const legend = document.createElement('div');
    legend.className = 'map-legend';
    legend.innerHTML =
      `<p class="map-legend-line"><span class="map-pin-sample map-pin-sample--business" aria-hidden="true"></span>Business — an SRCA-supported enterprise</p>` +
      `<p class="map-legend-line"><span class="map-pin-sample map-pin-sample--project" aria-hidden="true"></span>Project — a program such as clean water or school support</p>` +
      (haveMarkers
        ? `<p class="map-asof"><strong>${num(businessCount) ?? 0}</strong> · <strong>${num(projectCount) ?? 0}</strong>. Data as of ${when(data.asOf) || 'latest reporting'}.</p>`
        : '');

    mapBoard.innerHTML = '';
    mapBoard.append(svg, (() => { const wrap = document.createElement('div'); wrap.className = 'map-side'; wrap.append(legend, detail); return wrap; })());

    // ── Marker selection ──────────────────────────────────────────────────
    let selected = null;
    const renderDetail = (m) => {
      if (!m) {
        detail.innerHTML = '<p class="map-detail-hint">Select a marker to see details. Sample data is shown until verified records are added.</p>';
        return;
      }
      const isB = m.kind === 'business';
      detail.innerHTML =
        `<div class="map-detail-photo"><img src="${esc(photoFor(m))}" alt="Representative photo" loading="lazy"></div>` +
        `<p class="map-detail-kind">${typeName(m)}</p>` +
        `<h3>${esc(m.name)}</h3>` +
        `<dl class="map-detail-list">` +
        `<div><dt>Province</dt><dd>${esc(m.province || '—')}</dd></div>` +
        `<div><dt>Pillar</dt><dd>${esc(m.pillar || '—')}</dd></div>` +
        (isB ? `<div><dt>People employed</dt><dd>${num(m.employees) ?? '—'}</dd></div>` : '') +
        (isB ? `<div><dt>Monthly revenue</dt><dd>${money(m.monthlyRevenueSbd)}</dd></div>` : '') +
        (isB ? `<div><dt>Reporting month</dt><dd>${esc(m.month || '—')}</dd></div>` : '') +
        ((m.startDate) ? `<div><dt>Started</dt><dd>${started(m.startDate) || '—'}</dd></div>` : '') +
        `</dl>` +
        `<p class="map-detail-asof">${typeName(m)} — sample or approved-entry data as of ${when(data.asOf) || 'latest reporting'}.</p>` +
        `<p class="map-detail-photo-note">Representative image (placeholder).</p>`;
    };

    const select = (m, node) => {
      if (selected && selected.node) {
        selected.node.classList.remove('selected');
        selected.node.setAttribute('aria-pressed', 'false');
      }
      selected = { node, m };
      if (selected.node) {
        selected.node.classList.add('selected');
        selected.node.setAttribute('aria-pressed', 'true');
      }
      renderDetail(m);
    };

    const makeMarker = (m) => {
      const p = proj(m.latitude, m.longitude);
      const isB = m.kind === 'business';
      const group = el('g', { class: `map-marker-btn ${isB ? 'map-marker-business' : 'map-marker-project'}`, tabindex: '0', role: 'button', 'aria-pressed': 'false' });
      group.setAttribute('aria-label', `${typeName(m)}: ${m.name}, ${m.province || 'Solomon Islands'}. Select for details.`);
      // big invisible hit target for easy tapping + visible pin
      group.appendChild(el('circle', { cx: p.x, cy: p.y, r: 30, class: 'map-marker-hit', 'aria-hidden': 'true' }));
      if (isB) {
        group.appendChild(el('circle', { cx: p.x, cy: p.y, r: 13, class: 'map-pin-ring', 'aria-hidden': 'true' }));
        group.appendChild(el('circle', { cx: p.x, cy: p.y, r: 8, class: 'map-pin-core', 'aria-hidden': 'true' }));
      } else {
        // square marker for projects
        group.appendChild(el('rect', { x: p.x - 9, y: p.y - 9, width: 18, height: 18, rx: 4, class: 'map-sq-ring', 'aria-hidden': 'true' }));
        group.appendChild(el('rect', { x: p.x - 5, y: p.y - 5, width: 10, height: 10, rx: 2, class: 'map-sq-core', 'aria-hidden': 'true' }));
      }
      group.addEventListener('click', () => select(m, group));
      group.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select(m, group);
        }
      });
      return group;
    };

    if (haveMarkers) {
      markers.forEach(m => markerGroup.appendChild(makeMarker(m)));
      renderDetail(null);
    } else {
      detail.innerHTML = '<p class="map-detail-hint">No location data is available yet, but our work reaches communities across the Solomon Islands.</p>';
    }
  })();
})();