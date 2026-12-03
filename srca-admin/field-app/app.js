// SRCA Staff: screens and form handling. Storage and syncing live in sync.js.
//
// Plain JavaScript with no framework keeps the whole app small, well under
// the client's 1 MB first-load limit on slow, expensive connections.

(function () {
  'use strict';

  const S = window.SrcaSync;
  const view = document.getElementById('view');
  const toastBox = document.getElementById('toast');

  const explicitField = new URLSearchParams(location.search).get('workspace') === 'field' || location.hash.startsWith('#/');
  const loginUrl = () => '/login?next=' + encodeURIComponent('/app/' + (explicitField ? '?workspace=field' : '') + location.hash);

  let user = null;
  let reference = null;
  let serverReached = null;
  let photoProgress = null;
  let photoProblem = null;
  let draft = null; // the entry being written on the form screen

  // ── Small helpers ─────────────────────────────────────────────────────────

  const esc = value =>
    String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
  const thisMonth = () => today().slice(0, 7);
  const shortDate = ymd => (ymd ? new Date(`${ymd}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');

  // Line icons (24×24, drawn with the text color). Inline so the app needs no
  // extra downloads and works offline.
  const PATHS = {
    record: '<path d="M9 4h6v3H9z"/><path d="M15 5h2a2 2 0 0 1 2 2v4"/><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M8.5 11h5M8.5 15h3"/><path d="m14 21 1-3.5 4.6-4.6a1.6 1.6 0 0 1 2.3 2.3L17.3 19.8z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
    chev: '<path d="m9 5 7 7-7 7"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    cloudOk: '<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4.75 4.75 0 0 1-.5 9.5z"/><path d="m9.5 13.5 2 2 3.5-3.5"/>',
    cloudUp: '<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4.75 4.75 0 0 1-.5 9.5"/><path d="M12 20v-7M9 15.5l3-3 3 3"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.5 9.5"/>',
    tick: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    pin: '<path d="M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    camera: '<path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.6"/>',
    shop: '<path d="M4 10v10h16V10"/><path d="M3 10l1.6-5.5h14.8L21 10z"/><path d="M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M10 20v-5h4v5"/>',
    people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.6"/><path d="M15.5 14.2A5 5 0 0 1 21 19"/>',
    note: '<path d="M5 4h10l4 4v12H5z"/><path d="M15 4v4h4M8.5 12h7M8.5 16h5"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    alert: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.2v.1"/>',
    user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>',
    signout: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M10 8l-4 4 4 4M6 12h10"/>',
  };
  const icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;

  /** Green bar with a back arrow, used by every screen except home and "Saved!". */
  const appBar = (title, back = '#/') =>
    `<header class="appbar"><a class="appbar-back" href="${back}" aria-label="Back">${icon('back')}</a><h1>${esc(title)}</h1><span class="net" data-net></span></header>`;

  function greeting() {
    const h = new Date().getHours();
    return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }

  function ago(iso) {
    if (!iso) return 'never';
    const minutes = Math.round((Date.now() - new Date(iso)) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} hr ago`;
    return `${Math.round(hours / 24)} days ago`;
  }

  function toast(message) {
    toastBox.textContent = message;
    toastBox.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (toastBox.hidden = true), 4000);
  }

  function businessName(entry) {
    const b = reference && reference.businesses.find(x => Number(x.id) === Number(entry.data.businessId));
    return (b && b.name) || (entry.server && entry.server.businessName) || (entry.data?.entryType === 'people_served' ? 'People served' : 'Business');
  }

  /** The words and color shown for an entry's state. */
  function stateLabel(entry) {
    if (entry.state === 'queued') return ['On this phone, waiting to upload', 'wait'];
    if (entry.state === 'conflict') return ['Needs your choice', 'warn'];
    if (entry.state === 'invalid') return ['Needs fixing', 'warn'];
    const review = entry.server && entry.server.reviewStatus;
    if (review === 'approved') return ['Approved', 'ok'];
    if (review === 'rejected') return ['Not approved', 'warn'];
    return ['Uploaded · waiting for review', 'sent'];
  }

  // ── Connection indicator ──────────────────────────────────────────────────

  function showNet() {
    document.querySelectorAll('[data-net]').forEach(el => {
      el.textContent = photoProgress ? `${photoProgress.slow ? 'Slow photo upload' : 'Uploading photo'} · ${photoProgress.percent}% confirmed`
        : photoProblem ? 'Photos waiting to retry'
        : serverReached === true ? 'Connected' : serverReached === false ? 'Cannot reach SRCA' : 'Checking connection';
      el.className = serverReached === true ? 'net net--on' : 'net net--off';
    });
  }

  async function hydratePhotos(photos) {
    for (const image of view.querySelectorAll('[data-local-photo]')) {
      const photo = photos.find(p => p.photoId === image.dataset.localPhoto);
      if (!photo) continue;
      try {
        const source = await window.SrcaPhoto.preview(photo);
        if (!source || !image.isConnected) continue;
        // Data URLs survive IndexedDB round-trips on iOS without retaining
        // revocable Blob URLs or rebuilding every thumbnail on upload progress.
        image.onerror = async () => {
          image.onerror = null;
          try {
            const fallback = await window.SrcaPhoto.preview({ blob: photo.blob });
            if (fallback) image.src = fallback;
            else image.alt = 'Preview unavailable; photo remains saved';
          } catch { image.alt = 'Preview unavailable; photo remains saved'; }
        };
        image.src = source;
      } catch { image.alt = 'Preview unavailable; photo remains saved'; }
    }
  }

  // ── Router (#/, #/new, #/entries, #/entry/ID, #/edit/ID, #/conflict/ID) ───

  // Screens load data asynchronously. If the person (or a finished sync)
  // starts a newer screen before an older one has loaded, the older one must
  // not paint over it. Each route() call gets a number; only the latest paints.
  let renderSeq = 0;

  async function route() {
    renderSeq++;
    const [, page, id] = location.hash.replace(/^#/, '').split('/');
    window.scrollTo(0, 0);
    if (page === 'new') return renderForm(null);
    if (page === 'saved') return renderSaved(id);
    if (page === 'edit') return renderForm(id);
    if (page === 'entries') return renderList();
    if (page === 'entry') return renderDetail(id);
    if (page === 'conflict') return renderConflict(id);
    if (page === 'clock') return renderClock();
    return renderHome();
  }

  /** Paint a screen and refresh the Online/Offline pill in it. */
  function paint(html) {
    view.innerHTML = html;
    showNet();
  }

  function onFormScreen() {
    return /^#\/(new|edit)/.test(location.hash);
  }

  // ── Home ──────────────────────────────────────────────────────────────────

  async function renderHome() {
    const seq = renderSeq;
    const sum = await S.summary(user.id);
    const lastSync = await S.getMeta('lastSync');
    const signedOut = await S.getMeta('signedOut');
    const problem = await S.getMeta('lastProblem') || await S.getMeta('lastPhotoProblem');
    const mine = (await S.getAll('entries')).filter(e => e.ownerId === user.id);
    const waiting = sum.queued + sum.photosWaiting + sum.shiftsWaiting;
    const openShift = user.canClock ? (await myShifts()).find(s => !s.clockOut) : null;
    const parts = [
      sum.queued && `${sum.queued} ${sum.queued === 1 ? 'record' : 'records'}`,
      sum.photosWaiting && `${sum.photosWaiting} ${sum.photosWaiting === 1 ? 'photo' : 'photos'}`,
      sum.shiftsWaiting && `${sum.shiftsWaiting} clock ${sum.shiftsWaiting === 1 ? 'time' : 'times'}`,
    ].filter(Boolean);
    const day = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

    if (seq !== renderSeq) return;
    paint(`<div class="home">
      <header class="home-top">
        <a class="brand" href="#/"><img src="/app/emblem.png" alt="" width="112" height="85">SRCA Staff</a>
        <span class="net" data-net></span>
      </header>
      <section class="hello">
        <div class="hello-text">
          <h1>${greeting()}, ${esc(user.name.split(' ')[0])}</h1>
          <p>${esc(day)}${user.pillarName ? ` · ${esc(user.pillarName)}` : ''}</p>
        </div>
        <svg viewBox="0 0 360 92" aria-hidden="true" focusable="false">
          <circle cx="300" cy="34" r="13" fill="#e2bd62"/>
          <path d="M0 70c40-22 82-26 130-12 40 12 74 10 112-6 44-18 82-16 118 0v40H0z" fill="#c9dcc0"/>
          <path d="M0 82c56-14 112-14 170-2 58 12 120 10 190-6v18H0z" fill="#a8c79e"/>
          <path d="M214 54h44v22h-44z" fill="#f3ead6"/><path d="M208 56l28-18 28 18z" fill="#a9603d"/><path d="M231 64h9v12h-9z" fill="#7b5a3d"/>
          <path d="M64 76V58" stroke="#6b5136" stroke-width="3"/><circle cx="64" cy="50" r="13" fill="#7fa88b"/><circle cx="54" cy="57" r="8" fill="#8fb698"/>
        </svg>
      </section>
      <nav class="actions-list" aria-label="Main">
        <a class="action action--primary" href="#/new">${icon('record')}<span><strong>Record work</strong><small>Field activity and supporting photos</small></span>${icon('chev', 'chev')}</a>
        ${user.canClock ? `<a class="action ${openShift ? 'action--on' : ''}" href="#/clock">${icon('clock')}<span><strong>${openShift ? 'Clocked in' : 'Clock in'}</strong><small>${openShift ? `${esc(shiftBusiness(openShift))} · since ${esc(clockTime(openShift.clockIn))}` : 'Start your shift at a business'}</small></span>${icon('chev', 'chev')}</a>` : ''}
        <a class="action" href="#/entries">${icon('list')}<span><strong>My records</strong><small>${mine.length ? `${mine.length} on this phone` : 'Nothing recorded yet'}</small></span>${icon('chev', 'chev')}</a>
        ${user.workspace === '/admin' ? '<a class="button button--quiet" href="/admin">Switch view · Management Dashboard</a>' : ''}
      </nav>
      <section class="sync ${waiting ? 'sync--wait' : ''}" aria-labelledby="sync-h">
        ${icon(waiting ? 'cloudUp' : 'cloudOk')}
        <h2 id="sync-h">Saved on phone</h2>
        <div class="sync-body">
          ${waiting
            ? `<p class="status status--wait">${icon('cloudUp')}${esc(parts.join(', '))} waiting to upload</p>`
            : `<p class="status status--ok">${icon('check')}All records uploaded</p>`}
          ${sum.conflicts ? `<p class="warn-text">${sum.conflicts} ${sum.conflicts === 1 ? 'record needs' : 'records need'} your choice. <a href="#/entries">See records</a></p>` : ''}
          ${sum.invalid ? `<p class="warn-text">${sum.invalid} ${sum.invalid === 1 ? 'record needs' : 'records need'} fixing. <a href="#/entries">See records</a></p>` : ''}
          ${problem && waiting ? `<p class="warn-text small">${esc(problem)}</p>` : ''}
          <p class="muted small">Last synced ${esc(ago(lastSync))}. Syncs automatically when connected.</p>
          ${signedOut ? `<p class="warn-text">Your sign-in has expired. Your records are safe on this phone.</p><a class="button" href="${esc(loginUrl())}">Sign in to upload</a>` : `<button class="button button--quiet button--small" type="button" data-sync>Sync now</button>`}
        </div>
      </section>
      <section class="account" aria-labelledby="account-h">
        <div class="account-who">
          <span class="account-initial" aria-hidden="true">${esc(user.name.trim().charAt(0).toUpperCase())}</span>
          <span><strong id="account-h">${esc(user.name)}</strong><small>${esc(user.roleLabel)}${user.pillarName ? ` · ${esc(user.pillarName)}` : ''}</small></span>
        </div>
        <div class="account-buttons">
          <a class="button button--outline" href="/account">${icon('user')}My account</a>
          <button class="button button--signout" type="button" data-signout>${icon('signout')}Sign out</button>
        </div>
      </section>
      <p class="footer-note">${user.workspace === '/admin' ? '' : '<a href="/admin">Reports and stories</a>'}</p>
    </div>`);
  }

  function entryItem(entry) {
    const [label, tone] = stateLabel(entry);
    return `<li><a href="#/entry/${entry.clientId}">
      <span class="entry-title">${esc(businessName(entry))}</span>${icon('chev', 'chev')}
      <span class="muted">${esc(shortDate(entry.data.entryDate))}${entry.data.employees == null ? '' : ` · ${esc(entry.data.employees)} ${Number(entry.data.employees) === 1 ? 'employee' : 'employees'}`}</span>
      <span class="chip chip--${tone}">${esc(label)}</span></a></li>`;
  }

  // ── My entries ────────────────────────────────────────────────────────────

  async function renderList() {
    const seq = renderSeq;
    const entries = (await S.getAll('entries')).filter(e => e.ownerId === user.id).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
    if (seq !== renderSeq) return;
    paint(`${appBar('My records')}<div class="sheet">
      ${entries.length
        ? `<ul class="entry-list">${entries.map(entryItem).join('')}</ul>`
        : `<div class="empty">${icon('list')}<p>No records on this phone yet.</p></div>`}
      <p style="margin-top:1rem"><a class="big-button" href="#/new">${icon('plus')} Record work</a></p>
    </div>`);
  }

  // ── Entry detail ──────────────────────────────────────────────────────────

  async function renderDetail(clientId) {
    const seq = renderSeq;
    const entry = await S.get('entries', clientId);
    if (!entry) return renderMissing();
    const photos = await S.photosOf(clientId);
    const [label, tone] = stateLabel(entry);
    const d = entry.data;
    const canEdit = entry.state !== 'conflict' && !(entry.server && entry.server.reviewStatus === 'approved') && !(entry.photoSummary && entry.photoSummary.length);
    if (seq !== renderSeq) return;
    paint(`${appBar(businessName(entry), '#/entries')}<div class="sheet">
      <p class="status-line"><span class="chip chip--${tone}">${esc(label)}</span></p>
      ${entry.server && entry.server.reviewNote ? `<p class="card"><strong>Reviewer’s note:</strong> ${esc(entry.server.reviewNote)}</p>` : ''}
      ${entry.state === 'invalid' ? `<div class="alert" role="alert"><p>The server couldn’t accept this entry:</p><ul>${(entry.errors || []).map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
      ${entry.state === 'conflict' ? `<p class="alert">Someone else changed this entry before yours was sent. <a href="#/conflict/${entry.clientId}">Choose which version to keep</a></p>` : ''}
      <dl class="facts">
        <div><dt>People served</dt><dd>${esc(d.peopleServed ?? '—')}</dd></div>
        <div><dt>Report workers</dt><dd>${d.employees == null ? '—' : esc(d.employees)}</dd></div>
        <div><dt>Hours worked</dt><dd>${d.hoursWorked == null ? '—' : esc(d.hoursWorked)}</dd></div>
        <div><dt>Date</dt><dd>${esc(shortDate(d.entryDate))}</dd></div>
        <div><dt>Location</dt><dd>${d.latitude == null ? 'Not recorded' : `${Number(d.latitude).toFixed(4)}, ${Number(d.longitude).toFixed(4)}`}</dd></div>
      </dl>
      ${d.workers && d.workers.length ? `<h2>Who worked</h2><ul class="worker-summary">${d.workers.map(w => `<li><span>${esc(w.name)}</span><span>${esc(w.hours)} h</span></li>`).join('')}</ul>` : ''}
      ${d.note ? `<p>${esc(d.note)}</p>` : ''}
      ${photos.length ? `<h2>Photos</h2><ul class="photo-strip">${photos.map(p => `<li>${p.thumb || p.thumbData || p.blob ? `<img data-local-photo="${esc(p.photoId)}" alt="Photo${p.peopleShown ? ' of ' + esc(p.consents.map(c => c.personName).join(', ')) : ''}" width="96" height="96">` : ''}
        <span class="small muted" data-photo-progress="${esc(p.photoId)}">${attachmentStatus(p)}</span></li>`).join('')}</ul>` : ''}
      ${canEdit ? `<a class="big-button button--outline" href="#/edit/${entry.clientId}">Edit this record</a>` : ''}
      ${entry.photoSummary && entry.photoSummary.length ? '<p class="muted small">Recorded on another phone. Edit it there.</p>' : ''}
    </div>`);
    hydratePhotos(photos);
  }

  function renderMissing() {
    const seq = renderSeq;
    if (seq !== renderSeq) return;
    paint(`${appBar('Not found', '#/entries')}<div class="sheet"><p>That record isn’t on this phone. <a href="#/entries">My records</a></p></div>`);
  }

  // ── Saved! ────────────────────────────────────────────────────────────────
  // Shown after saving a record. It updates by itself as the upload goes:
  // "will upload when internet comes back" → "uploading" → "uploaded".

  async function renderSaved(clientId) {
    const seq = renderSeq;
    const entry = await S.get('entries', clientId);
    if (!entry) return renderHome();
    const photos = await S.photosOf(clientId);
    const photosLeft = photos.filter(p => !p.complete).length;
    let card;
    if (entry.state === 'invalid' || entry.state === 'conflict') {
      card = `<div class="saved-card">${icon('alert')}<div><strong>It needs a look before it can upload</strong><span><a href="#/entry/${esc(clientId)}">Open the record</a> to see why.</span></div></div>`;
    } else if (entry.state === 'queued' || photosLeft) {
      card = `<div class="saved-card">${icon('cloudUp')}<div><strong>Waiting to upload</strong><span>This record is safe on your phone. Keep the app open to retry, or tap Sync now on Home.</span></div></div>`;
    } else {
      card = `<div class="saved-card saved-card--sent">${icon('cloudOk')}<div><strong>Uploaded to SRCA</strong><span>A manager will review it.</span></div></div>`;
    }
    const sent = entry.state === 'sent' && !photosLeft;
    if (seq !== renderSeq) return;
    paint(`<section class="saved" aria-live="polite">
      <svg class="saved-mark" viewBox="0 0 120 120" aria-hidden="true">
        <g class="rays" stroke="#3a9a4f" stroke-width="5" stroke-linecap="round"><path d="M60 4v12M17 22l8 8M103 22l-8 8M4 60h12M116 60h-12"/></g>
        <circle cx="60" cy="64" r="38" fill="#2f8a45"/><path d="m42 64 12 12 24-25" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <h1>Saved!</h1>
      <p class="saved-lead">${sent ? 'Your record is saved and uploaded.' : 'Your record is saved on your phone.'}</p>
      ${card}
      <a class="big-button" href="#/">${icon('tick')} Done</a>
      <a class="big-button button--outline" href="#/new">${icon('plus')} Record another</a>
    </section>`);
  }

  // ── Time clock ────────────────────────────────────────────────────────────
  // Staff clock in when they start work at a business and clock out when they
  // finish. Works with no signal: the times are saved on the phone and sent
  // later. Past shifts can't be changed here; a manager corrects mistakes.

  const clockTime = iso => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const clockDay = iso => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const hoursText = ms => {
    const minutes = Math.max(0, Math.round(ms / 60000));
    return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
  };
  const shiftHours = s => (s.clockOut ? (new Date(s.clockOut) - new Date(s.clockIn)) / 3600000 : 0);
  const shiftBusiness = s => {
    const b = reference && reference.businesses.find(x => Number(x.id) === Number(s.businessId));
    return (b && b.name) || s.businessName || 'Business';
  };

  async function myShifts() {
    return (await S.getAll('shifts')).filter(s => s.ownerId === user.id).sort((a, b) => (a.clockIn < b.clockIn ? 1 : -1));
  }

  function shiftState(s) {
    if (s.state === 'invalid') return ['Not accepted: ask a manager', 'warn'];
    if (s.state === 'queued') return ['Waiting to send', 'wait'];
    if (s.server && s.server.editedByName) return [`${s.server.source === 'manager' ? 'Added' : 'Corrected'} by ${s.server.editedByName}`, 'sent'];
    return ['Sent', 'ok'];
  }

  async function renderClock() {
    const seq = renderSeq;
    reference = (await S.getMeta('reference')) || reference;
    if (!user.canClock) {
      if (seq !== renderSeq) return;
      paint(`${appBar('Clock in')}<div class="sheet"><p>Only Staff accounts clock in. Managers and Admins see everyone’s shifts on the admin site’s Time clock screen.</p></div>`);
      return;
    }
    const shifts = await myShifts();
    const open = shifts.find(s => !s.clockOut);
    const last = await S.getMeta('lastClockBusiness');
    const now = new Date();
    const weekStart = new Date(now);
    weekStart.setHours(0, 0, 0, 0);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7)); // Monday
    const sum = list => list.reduce((total, s) => total + shiftHours(s), 0);
    const week = sum(shifts.filter(s => new Date(s.clockIn) >= weekStart));
    const month = sum(shifts.filter(s => new Date(s.clockIn).toLocaleDateString('en-CA').slice(0, 7) === thisMonth()));
    const businesses = (reference && reference.businesses) || [];
    if (seq !== renderSeq) return;
    paint(`${appBar(open ? 'Clocked in' : 'Clock in')}<div class="sheet">
      ${open ? `
        <section class="card clock-card clock-card--on" aria-live="polite">
          ${icon('clock', 'clock-face')}
          <p class="clock-label">You’re clocked in at</p>
          <p class="clock-business">${esc(shiftBusiness(open))}</p>
          <p class="muted">Since ${esc(clockTime(open.clockIn))}</p>
          <strong class="clock-elapsed" data-elapsed="${esc(open.clockIn)}">${esc(hoursText(now - new Date(open.clockIn)))}</strong>
          <button class="big-button" type="button" data-clock-out="${esc(open.clientId)}">${icon('clock')} Clock out</button>
        </section>` : businesses.length ? `
        <section class="card clock-card">
          ${icon('clock', 'clock-face')}
          <h2 class="sheet-title" style="margin-top:0">Where are you working?</h2>
          <label class="field">${icon('shop')}<span class="field-body"><span class="field-label">Business</span>
            <select id="clock-business">${businesses.map(b => `<option value="${b.id}" ${Number(last) === Number(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></span></label>
          <button class="big-button" type="button" data-clock-in>${icon('clock')} Clock in</button>
        </section>` : '<p class="alert">This phone doesn’t have the list of businesses yet. Connect once to download it.</p>'}
      <dl class="facts">
        <div><dt>This week</dt><dd>${esc(hoursText(week * 3600000))}</dd></div>
        <div><dt>This month</dt><dd>${esc(hoursText(month * 3600000))}</dd></div>
      </dl>
      <p class="muted small">Times are saved offline and sync when connected. Recorded shifts cannot be edited here; ask a manager to correct missed clock-ins or clock-outs.</p>
      ${shifts.length ? `<h2>Recent shifts</h2><ul class="shift-list">${shifts.slice(0, 20).map(s => {
        const [label, tone] = shiftState(s);
        return `<li>
          <span class="shift-main"><strong>${esc(clockDay(s.clockIn))}</strong> · ${esc(shiftBusiness(s))}</span>
          <span class="muted">${esc(clockTime(s.clockIn))} – ${s.clockOut ? esc(clockTime(s.clockOut)) : 'now'}${s.clockOut ? ` · ${esc(hoursText(shiftHours(s) * 3600000))}` : ''}</span>
          <span class="chip chip--${tone}">${esc(label)}</span>
          ${s.state === 'invalid' ? `<span class="warn-text small">${esc((s.errors || []).join(' '))}</span>` : ''}
        </li>`;
      }).join('')}</ul>` : ''}
    </div>`);
  }

  async function clockIn() {
    const select = document.getElementById('clock-business');
    if (!select || !select.value) return;
    if ((await myShifts()).some(s => !s.clockOut)) return route(); // already clocked in (e.g. in another tab)
    const shift = { clientId: S.uuid(), ownerId: user.id, businessId: Number(select.value), clockIn: new Date().toISOString(), clockOut: null, state: 'queued', errors: null };
    await S.saveShift(shift);
    await S.setMeta('lastClockBusiness', shift.businessId);
    toast(`Clocked in at ${clockTime(shift.clockIn)}.`);
    route();
    requestSync();
  }

  async function clockOut(clientId) {
    const shift = await S.get('shifts', clientId);
    if (!shift || shift.clockOut) return route();
    const out = new Date();
    shift.clockOut = out.toISOString();
    shift.state = 'queued';
    await S.saveShift(shift);
    toast(`Clocked out. ${hoursText(out - new Date(shift.clockIn))} recorded.`);
    route();
    requestSync();
  }

  // Keep the "clocked in for…" time current while the clock screen is open.
  setInterval(() => {
    const el = document.querySelector('[data-elapsed]');
    if (el) el.textContent = hoursText(Date.now() - new Date(el.dataset.elapsed));
  }, 30000);

  // ── Conflict: choose a version ────────────────────────────────────────────

  const COMPARE = [
    ['Business', e => businessName({ data: e, server: e })],
    ['Date', e => e.entryDate],
    ['People served', e => e.peopleServed],
    ['Report workers', e => e.employees],
    ['Hours worked', e => e.hoursWorked],
    ['Note', e => e.note || '—'],
  ];

  async function renderConflict(clientId) {
    const seq = renderSeq;
    const entry = await S.get('entries', clientId);
    if (!entry || entry.state !== 'conflict') return renderDetail(clientId);
    const server = entry.serverCopy;
    const rows = COMPARE.map(([label, fn]) => {
      const mine = String(fn(entry.data));
      const theirs = String(fn(server));
      return `<tr class="${mine !== theirs ? 'differs' : ''}"><th scope="row">${label}</th><td>${esc(mine)}</td><td>${esc(theirs)}</td></tr>`;
    }).join('');
    if (seq !== renderSeq) return;
    paint(`${appBar('Choose a version', `#/entry/${clientId}`)}<div class="sheet">
      <p>This record was changed somewhere else (another phone or the admin site) before your changes were uploaded. Nothing has been lost: pick the version to keep. Differences are highlighted.</p>
      ${server.reviewStatus === 'approved' ? '<p class="alert">The server version has been approved. To upload your changes, ask a manager to move the report back to pending, then choose Keep mine. Otherwise, choose Keep the server’s to discard your changes.</p>' : ''}
      <table class="compare"><thead><tr><th></th><th scope="col">Your version</th><th scope="col">Version on the server</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="actions">
        <button class="button" type="button" data-keep="mine" data-id="${clientId}">Keep mine</button>
        <button class="button button--quiet" type="button" data-keep="server" data-id="${clientId}">Keep the server’s</button>
      </div>
    </div>`);
  }

  // ── New / edit entry form ─────────────────────────────────────────────────

  function projectOptions(pillarId, selected) {
    return '<option value="">Choose a business</option>' + reference.businesses.filter(project => Number(project.pillarId) === Number(pillarId))
      .map(project => `<option value="${project.id}" ${Number(selected) === Number(project.id) ? 'selected' : ''}>${esc(project.name)}</option>`).join('');
  }

  async function renderForm(clientId) {
    const seq = renderSeq;
    reference = (await S.getMeta('reference')) || reference;
    if (!reference || !reference.businesses.length) {
      if (seq !== renderSeq) return;
      paint(`${appBar('Record work')}<div class="sheet"><p class="alert">This phone doesn’t have the list of businesses yet. Connect once to download it, then you can record without internet.</p></div>`);
      return;
    }
    if (clientId) {
      const entry = await S.get('entries', clientId);
      if (!entry) return renderMissing();
      const photos = await S.photosOf(clientId);
      if (seq !== renderSeq) return;
      draft = { entry, data: { ...entry.data }, photos: photos.map(p => ({ ...p })) };
    } else {
      if (seq !== renderSeq) return;
      draft = { entry: null, data: { entryDate: today(), periodMonth: thisMonth(), hoursFrom: 'clock' }, photos: [] };
      locate();
    }
    const d = draft.data;
    // Older offline reference caches lack the pillar list. Derive it from the cached projects.
    const names = { 1: 'Education', 2: 'Basic human needs', 3: 'Job creation' };
    const pillars = reference.pillars || [...new Set(reference.businesses.map(p => p.pillarId))]
      .map(id => ({ id, name: names[id] || 'Pillar ' + id }));
    const restricted = user.pillarId != null && !user.allPillars;
    const selectedPillar = reference.businesses.find(p => Number(p.id) === Number(d.businessId))?.pillarId
      || (restricted ? user.pillarId : d.pillarId);
    const options = projectOptions(selectedPillar, d.businessId);
    if (seq !== renderSeq) return;
    paint(`${appBar(clientId ? 'Edit record' : 'Record work', clientId ? `#/entry/${clientId}` : '#/')}<div class="sheet">
      <h2 class="sheet-title">Record field activity</h2>
      <div id="form-errors" class="alert" role="alert" tabindex="-1" hidden></div>
      <form id="entry-form" class="form" novalidate>
        ${restricted ? '' : `<label class="field"><span class="field-body"><span class="field-label">Pillar</span>
          <select data-report-pillar required><option value="">Choose a pillar</option>${pillars.map(p => `<option value="${p.id}" ${Number(p.id) === Number(selectedPillar) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></span></label>`}
        <label class="field">${icon('shop')}<span class="field-body"><span class="field-label">Business</span>
          <select name="businessId" ${selectedPillar ? '' : 'disabled'}>${options}</select>
          <span class="hint">Required for business activity. Optional for people-served reports.</span></span></label>
        <label class="field"><span class="field-body"><span class="field-label">Report type</span>
          <select name="entryType"><option value="business_metrics">Business activity</option><option value="people_served" ${d.entryType === 'people_served' ? 'selected' : ''}>People served</option></select></span></label>
        <label class="field"><span class="field-body"><span class="field-label">People served</span>
          <input type="number" name="peopleServed" min="0" max="1000000" step="1" inputmode="numeric" value="${esc(d.peopleServed ?? '')}">
          <span class="hint">Enter the number of service encounters for this activity. Someone served again in another activity may be counted again.</span></span></label>
        <label class="field">${icon('calendar')}<span class="field-body"><span class="field-label">Date</span>
          <input type="date" name="entryDate" value="${esc(d.entryDate)}" max="${today()}" required></span></label>
        <div class="field field--static">${icon('pin')}<span class="field-body"><span class="field-label">Location added automatically</span><span id="gps" aria-live="polite"></span></span></div>

        <div class="photos">
          <div class="photos-head"><strong>Photos</strong><span class="hint">Optional · up to 6</span></div>
          <p id="photo-count" role="status" aria-live="polite"></p>
          <p id="photo-feedback" role="status" aria-live="polite"></p>
          <div id="photo-list"></div>
          <label class="button add-photo">${icon('camera')} Take photo
            <input type="file" aria-label="Take photo" accept="image/*" capture="environment" data-add-photo class="sr-only"></label>
          <label class="button add-photo">Choose from gallery
            <input type="file" aria-label="Choose from gallery" accept="image/*" multiple data-add-photo class="sr-only"></label>
          <p class="under">Only if the people in it agreed</p>
        </div>

        <label class="field">${icon('note')}<span class="field-body"><span class="field-label">What did you do? <span class="hint">(optional)</span></span>
          <textarea name="note" rows="3" maxlength="1000">${esc(d.note)}</textarea></span></label>

        <button class="big-button" type="submit">Save ${icon('arrow')}</button>
        <p class="under">Saves on this phone, even without internet. It uploads later by itself.</p>
      </form>
    </div>`);
    renderPhotos();
    showGps();
  }

  // GPS works without mobile data, but the first fix can take a while.
  function locate() {
    if (!navigator.geolocation) return (draft.gps = { status: 'unavailable' });
    draft.gps = { status: 'finding' };
    const mine = draft;
    navigator.geolocation.getCurrentPosition(
      pos => {
        mine.gps = { status: 'ok', latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy };
        if (draft === mine) showGps();
      },
      () => {
        mine.gps = { status: 'failed' };
        if (draft === mine) showGps();
      },
      { enableHighAccuracy: true, timeout: 30000, maximumAge: 5 * 60 * 1000 },
    );
  }

  function showGps() {
    const box = document.getElementById('gps');
    if (!box || !draft) return;
    if (draft.entry) {
      box.innerHTML = draft.data.latitude == null ? '<span class="field-wait">No location recorded</span>' : `<span class="field-ok">${icon('tick')}Kept from the original record</span>`;
      return;
    }
    const g = draft.gps || {};
    box.innerHTML =
      g.status === 'ok'
        ? `<span class="field-ok">${icon('tick')}GPS added (within ${Math.round(g.accuracy)} m)</span>`
        : g.status === 'finding'
          ? '<span class="field-wait">Finding location…</span>'
          : '<span class="field-wait">Couldn’t get a location; it will still save.</span> <button class="link" type="button" data-retry-gps>Try again</button>';
  }

  // Photos are shrunk on the phone before saving: about 100–200 KB each
  // instead of 3–5 MB, which saves storage, data and upload time.
  async function addPhotos(files) {
    const mine = draft;
    if (!files.length || mine.processingPhotos) return;
    mine.processingPhotos = true;
    const feedback = document.getElementById('photo-feedback');
    feedback.textContent = 'Preparing photo…';
    const controls = [...view.querySelectorAll('[data-add-photo], #entry-form [type="submit"]')];
    controls.forEach(control => { control.disabled = true; });
    let failed = false;
    let limited = false;
    for (const file of files) {
      if (mine.photos.length >= 6) {
        limited = true;
        break;
      }
      try {
        const prepared = await window.SrcaPhoto.prepare(file);
        if (draft !== mine) break;
        mine.photos.push({ photoId: S.uuid(), ...prepared, peopleShown: null, consents: [] });
        renderPhotos();
      } catch {
        failed = true;
      }
    }
    mine.processingPhotos = false;
    controls.forEach(control => { control.disabled = false; });
    if (draft === mine) feedback.textContent = [
      failed ? 'That file couldn’t be read as a photo. Choose another image.' : '',
      limited ? 'Up to 6 photos per report.' : '',
    ].filter(Boolean).join(' ');
  }

  function attachmentStatus(photo) {
    if (photo.complete) return 'Uploaded';
    if (!photo.clientId) return 'Attached locally · Save report to keep';
    if (photo.uploadError) return 'Upload error · Saved on this phone · Waiting to retry';
    return 'Saved on this phone · Queued for upload';
  }

  function renderPhotos() {
    const list = document.getElementById('photo-list');
    if (!list) return;
    document.getElementById('photo-count').textContent = `${draft.photos.length} ${draft.photos.length === 1 ? 'photo attached' : 'photos attached'}`;
    list.innerHTML = draft.photos
      .map((p, i) => {
        const people = p.consents
          .map(
            (c, j) => `
          <div class="person" data-photo="${i}" data-person="${j}">
            <label>Name <input data-field="personName" value="${esc(c.personName)}" autocomplete="off"></label>
            <label class="check"><input type="checkbox" data-field="isChild" ${c.isChild ? 'checked' : ''}> Under 18</label>
            ${c.isChild ? `<label>Parent or guardian’s name <input data-field="guardianName" value="${esc(c.guardianName)}" autocomplete="off"></label>` : ''}
            <label class="check"><input type="checkbox" data-field="consentGiven" ${c.consentGiven ? 'checked' : ''}>
              ${c.isChild ? 'The parent or guardian agreed' : 'They agreed'} to SRCA using this photo</label>
            <button class="link" type="button" data-remove-person>Remove person</button>
          </div>`,
          )
          .join('');
        return `
        <div class="photo-card" data-photo="${i}">
          <img data-local-photo="${esc(p.photoId)}" alt="Photo ${i + 1}" width="88" height="88">
          <div>
            <p class="small muted" style="margin:0 0 .3rem">Photo ${i + 1} · ${Math.round(p.size / 1024)} KB</p>
            <p class="small" data-photo-progress="${esc(p.photoId)}">${attachmentStatus(p)}</p>
            <fieldset class="choice"><legend>Are there people in this photo?</legend>
              <label><input type="radio" name="people-${i}" value="yes" ${p.peopleShown === true ? 'checked' : ''} data-people> Yes</label>
              <label><input type="radio" name="people-${i}" value="no" ${p.peopleShown === false ? 'checked' : ''} data-people> No</label>
            </fieldset>
            ${p.peopleShown ? `${people}<button class="button button--quiet button--small" type="button" data-add-person>${icon('plus')} Add a person</button>` : ''}
            <button class="link danger" type="button" data-remove-photo>Remove photo</button>
          </div>
        </div>`;
      })
      .join('');
    hydratePhotos(draft.photos);
  }

  /** Copy the form's values into the draft (so photo re-renders don't lose typing). */
  function readForm() {
    const form = document.getElementById('entry-form');
    const f = new FormData(form);
    Object.assign(draft.data, {
      businessId: f.get('businessId') ? Number(f.get('businessId')) : null,
      entryDate: f.get('entryDate'),
      periodMonth: String(f.get('entryDate') || '').slice(0, 7) || null, // the month of the date
      note: String(f.get('note') || '').trim(),
      entryType: f.get('entryType'),
      pillarId: Number(form.querySelector('[data-report-pillar]')?.value || user.pillarId) || null,
      peopleServed: f.get('peopleServed') === '' ? null : Number(f.get('peopleServed')),
    });
    draft.data.hoursFrom = draft.data.entryType === 'people_served' ? 'typed' : 'clock';
  }

  /** The same rules the server checks (lib/entries.js), in plain words. */
  function problems() {
    const d = draft.data;
    const list = [];
    if (!d.businessId && d.entryType !== 'people_served') list.push('Choose a business.');
    if (!d.businessId && d.entryType === 'people_served' && !d.pillarId) list.push('Choose a pillar.');
    if ((d.peopleServed != null || d.entryType === 'people_served') &&
        (!Number.isInteger(d.peopleServed) || d.peopleServed < 0 || d.peopleServed > 1000000)) {
      list.push('Enter a whole number of people served between 0 and 1,000,000.');
    }
    if (!d.entryDate) list.push('Enter the date.');
    draft.photos.forEach((p, i) => {
      const n = `Photo ${i + 1}`;
      if (p.peopleShown === null) list.push(`${n}: say whether there are people in it.`);
      if (p.peopleShown && !p.consents.length) list.push(`${n}: add each person shown.`);
      p.consents.forEach(c => {
        if (!c.personName.trim()) list.push(`${n}: enter each person’s name.`);
        if (c.isChild && !c.guardianName.trim()) list.push(`${n}: a child needs a parent or guardian’s name.`);
        if (!c.consentGiven) list.push(`${n}: ${c.personName.trim() || 'each person'} must agree to the photo being used.`);
      });
    });
    return [...new Set(list)];
  }

  async function saveDraft() {
    if (draft.processingPhotos) return;
    readForm();
    const errors = problems();
    const box = document.getElementById('form-errors');
    if (errors.length) {
      box.innerHTML = `<p>Please fix ${errors.length === 1 ? 'this' : 'these'}:</p><ul>${errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>`;
      box.hidden = false;
      box.focus();
      return;
    }
    const now = new Date().toISOString();
    const entry = draft.entry || { clientId: S.uuid(), ownerId: user.id, createdAt: now, baseVersion: 0 };
    const gps = draft.gps || {};
    entry.data = {
      ...draft.data,
      recordedAt: (entry.data && entry.data.recordedAt) || now,
      latitude: draft.entry ? draft.data.latitude : gps.status === 'ok' ? gps.latitude : null,
      longitude: draft.entry ? draft.data.longitude : gps.status === 'ok' ? gps.longitude : null,
      gpsAccuracy: draft.entry ? draft.data.gpsAccuracy : gps.status === 'ok' ? Math.round(gps.accuracy) : null,
    };
    Object.assign(entry, { state: 'queued', changeId: S.uuid(), errors: null, updatedAt: now });
    const photos = draft.photos.map(p => ({ ...p, consents: p.consents.map(c => ({ ...c, personName: c.personName.trim(), guardianName: c.isChild ? c.guardianName.trim() : '' })) }));
    await S.saveEntry(entry, photos);
    draft = null;
    location.hash = `#/saved/${entry.clientId}`;
    requestSync();
  }

  // ── Events (one listener per type, delegated) ─────────────────────────────

  view.addEventListener('submit', event => {
    if (event.target.id === 'entry-form') {
      event.preventDefault();
      saveDraft();
    }
  });

  view.addEventListener('change', event => {
    const t = event.target;
    if (t.matches('[data-report-pillar]')) {
      const projects = t.form.elements.businessId;
      projects.innerHTML = projectOptions(t.value);
      projects.disabled = !t.value;
    } else if (t.matches('[data-add-photo]')) {
      readForm();
      addPhotos([...t.files]);
      t.value = '';
    } else if (t.matches('[data-people]')) {
      readForm();
      const p = draft.photos[Number(t.closest('[data-photo]').dataset.photo)];
      p.peopleShown = t.value === 'yes';
      if (p.peopleShown && !p.consents.length) p.consents.push({ personName: '', isChild: false, guardianName: '', consentGiven: false });
      if (!p.peopleShown) p.consents = [];
      renderPhotos();
    } else if (t.matches('[data-field="isChild"]')) {
      personOf(t).isChild = t.checked;
      readForm();
      renderPhotos();
    } else if (t.matches('[data-field="consentGiven"]')) {
      personOf(t).consentGiven = t.checked;
    }
  });

  view.addEventListener('input', event => {
    const t = event.target;
    if (t.matches('[data-field="personName"], [data-field="guardianName"]')) personOf(t)[t.dataset.field] = t.value;
  });

  function personOf(el) {
    const row = el.closest('[data-person]');
    return draft.photos[Number(row.dataset.photo)].consents[Number(row.dataset.person)];
  }

  view.addEventListener('click', async event => {
    const t = event.target.closest('button');
    if (!t) return;
    if (t.matches('[data-clock-in]')) {
      t.disabled = true;
      await clockIn();
    } else if (t.matches('[data-clock-out]')) {
      t.disabled = true;
      await clockOut(t.dataset.clockOut);
    } else if (t.matches('[data-sync]')) {
      t.disabled = true;
      t.textContent = 'Syncing…';
      const result = await S.run();
      toast(result.signedOut ? 'Please sign in again.' : result.problem || (result.sent ? `Sent ${result.sent} ${result.sent === 1 ? 'entry' : 'entries'}.` : 'Synced.'));
      route();
    } else if (t.matches('[data-add-person]')) {
      readForm();
      draft.photos[Number(t.closest('[data-photo]').dataset.photo)].consents.push({ personName: '', isChild: false, guardianName: '', consentGiven: false });
      renderPhotos();
    } else if (t.matches('[data-remove-person]')) {
      readForm();
      const row = t.closest('[data-person]');
      draft.photos[Number(row.dataset.photo)].consents.splice(Number(row.dataset.person), 1);
      renderPhotos();
    } else if (t.matches('[data-remove-photo]')) {
      readForm();
      draft.photos.splice(Number(t.closest('[data-photo]').dataset.photo), 1);
      renderPhotos();
    } else if (t.matches('[data-retry-gps]')) {
      locate();
      showGps();
    } else if (t.matches('[data-keep]')) {
      try {
        if (t.dataset.keep === 'mine') {
          await S.keepMyVersion(t.dataset.id);
          requestSync();
        } else {
          await S.keepServerVersion(t.dataset.id);
        }
        location.hash = `#/entry/${t.dataset.id}`;
      } catch {
        toast('You need signal to do this. Try again when connected.');
      }
    } else if (t.matches('[data-signout]')) {
      signOut();
    }
  });

  async function signOut() {
    const sum = await S.summary(user.id);
    if (sum.queued || sum.photosWaiting || sum.shiftsWaiting) {
      toast('Some entries haven’t been sent yet. Sync before signing out so nothing is lost.');
      return;
    }
    try {
      const session = await S.refreshSession();
      await S.signOut(session.csrfToken);
    } catch {
      toast('You need signal to sign out.');
      return;
    }
    location.replace('/login');
  }

  // ── Syncing triggers ──────────────────────────────────────────────────────

  function requestSync() {
    S.run();
    // Android Background Sync is supplemental to the foreground attempt.
    navigator.serviceWorker?.ready.then(worker =>
      worker?.sync?.register('srca-sync')).catch(() => {});
  }

  let registration;
  let lastWorkerCheck = 0;
  let starting;
  function resume() {
    if (document.visibilityState === 'hidden' || starting) return;
    const now = Date.now();
    if (now - lastWorkerCheck >= 60000) {
      lastWorkerCheck = now;
      registration?.then(worker => worker?.update()).catch(() => {});
    }
    if (user) S.run();
    else launch();
  }

  function syncFinished(status) {
    serverReached = !status.transport && !status.signedOut;
    showNet();
    refreshIfIdle();
  }

  async function refreshIfIdle() {
    if (!user) return;
    const current = await S.getMeta('user');
    if (!current || current.id !== user.id || current.role !== user.role || current.pillarId !== user.pillarId || current.allPillars !== user.allPillars) {
      return location.reload();
    }
    if (onFormScreen()) return; // never redraw a form someone is typing in
    user = current;
    reference = await S.getMeta('reference');
    route();
  }

  window.addEventListener('srca-sync-end', event => syncFinished(event.detail));
  async function photoEvent(type, detail) {
    if (type === 'progress') {
      photoProgress = detail;
      photoProblem = null;
      if (detail.received > 0) serverReached = true;
      for (const el of document.querySelectorAll('[data-photo-progress]')) {
        if (el.dataset.photoProgress === detail.photoId) el.textContent = detail.complete ? 'Uploaded' : `Uploading · ${detail.percent}% confirmed`;
      }
    } else if (type === 'photo-end') {
      photoProgress = null;
      photoProblem = detail.problem;
      // Update status without redrawing an open form or losing consent edits.
      for (const el of document.querySelectorAll('[data-photo-progress]')) {
        const photo = await S.get('photos', el.dataset.photoProgress);
        if (photo && el.isConnected) el.textContent = attachmentStatus(photo);
      }
      refreshIfIdle();
    }
    showNet();
  }
  window.addEventListener('srca-progress', event => photoEvent('progress', event.detail));
  window.addEventListener('srca-photo-end', event => photoEvent('photo-end', event.detail));
  if ('BroadcastChannel' in window) new BroadcastChannel('srca-field').onmessage = event => {
    if (event.data.type === 'sync-end') syncFinished(event.data);
    if (['progress', 'photo-end'].includes(event.data.type)) photoEvent(event.data.type, event.data);
    if (event.data.type === 'signed-out') location.replace('/login');
  };
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', event => { if (event.persisted) resume(); });
  window.addEventListener('focus', resume);
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', resume);
  setInterval(async () => {
    if (document.visibilityState === 'hidden' || !user || starting) return;
    const sum = await S.summary(user.id);
    if (sum.queued || sum.photosWaiting || sum.shiftsWaiting) S.run();
  }, 30000);

  // ── Start ─────────────────────────────────────────────────────────────────

  async function start() {
    showNet();
    if ('serviceWorker' in navigator) registration ||= navigator.serviceWorker.register('/app/sw.js', { scope: '/app/', updateViaCache: 'none' }).catch(() => {});
    if (S.isOfflineLocked()) await S.clearOfflineIdentity();
    user = await S.getMeta('user');
    let session;
    try {
      session = await S.refreshSession(user ? 4000 : undefined);
      serverReached = true;
      if (session.user.workspace === '/admin' && !explicitField) return location.replace('/admin');
      user = session.user;
    } catch (error) {
      serverReached = !error.transport;
      if (error.code === 'role') {
        await S.clearOfflineIdentity();
        return location.replace('/login');
      }
      if (error.signedOut) {
        if (!user || (user.workspace === '/admin' && !explicitField)) return location.replace(loginUrl());
        await S.setMeta('signedOut', true);
      } else if (!error.transport && !user) {
        paint('<p class="alert">We couldn’t open SRCA Staff. Reload the page to try again.</p>');
        return;
      }
    }
    if (!user) {
      paint(`<div class="home"><header class="home-top"><span class="brand"><img src="/app/emblem.png" alt="" width="112" height="85">SRCA Staff</span><span class="net" data-net></span></header>
        <p class="alert">Connect to the internet once to sign in. After that, field recording works without internet.</p></div>`);
      return;
    }
    reference = await S.getMeta('reference');
    route();
    if (session) S.run();
  }

  function launch() {
    starting ||= start().finally(() => { starting = null; });
  }

  launch();
})();
