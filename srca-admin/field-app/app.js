// SRCA Field: screens and form handling. Storage and syncing live in sync.js.
//
// Plain JavaScript with no framework keeps the whole app small, well under
// the client's 1 MB first-load limit on slow, expensive connections.

(function () {
  'use strict';

  const S = window.SrcaSync;
  const view = document.getElementById('view');
  const netStatus = document.getElementById('net-status');
  const toastBox = document.getElementById('toast');

  let user = null;
  let reference = null;
  let draft = null; // the entry being written on the form screen

  // ── Small helpers ─────────────────────────────────────────────────────────

  const esc = value =>
    String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
  const thisMonth = () => today().slice(0, 7);
  const monthName = ym => (ym ? new Date(`${ym}-01T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '');
  const money = n => (n == null || n === '' ? '—' : `SI$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);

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
    return (b && b.name) || (entry.server && entry.server.businessName) || 'Business';
  }

  /** The words and color shown for an entry's state. */
  function stateLabel(entry) {
    if (entry.state === 'queued') return ['On this phone, waiting to send', 'wait'];
    if (entry.state === 'conflict') return ['Needs your choice', 'warn'];
    if (entry.state === 'invalid') return ['Needs fixing', 'warn'];
    const review = entry.server && entry.server.reviewStatus;
    if (review === 'approved') return ['Approved', 'ok'];
    if (review === 'rejected') return ['Not approved', 'warn'];
    return ['Sent · waiting for review', 'sent'];
  }

  // ── Connection indicator ──────────────────────────────────────────────────

  function showNet() {
    netStatus.textContent = navigator.onLine ? 'Online' : 'Offline';
    netStatus.className = navigator.onLine ? 'net net--on' : 'net net--off';
  }

  // ── Router (#/, #/new, #/entries, #/entry/ID, #/edit/ID, #/conflict/ID) ───

  // Screens load data asynchronously. If the person (or a finished sync)
  // starts a newer screen before an older one has loaded, the older one must
  // not paint over it. Each route() call gets a number; only the latest paints.
  let renderSeq = 0;

  async function route() {
    renderSeq++;
    const [, page, id] = location.hash.replace(/^#/, '').split('/');
    const clockTab = document.querySelector('.tabs a[data-tab="clock"]');
    if (clockTab) clockTab.hidden = !(user && user.canClock);
    document.querySelectorAll('.tabs a').forEach(a => a.removeAttribute('aria-current'));
    const tab = document.querySelector(`.tabs a[data-tab="${page || 'home'}"]`);
    if (tab) tab.setAttribute('aria-current', 'page');
    if (page === 'new') return renderForm(null);
    if (page === 'edit') return renderForm(id);
    if (page === 'entries') return renderList();
    if (page === 'entry') return renderDetail(id);
    if (page === 'conflict') return renderConflict(id);
    if (page === 'clock') return renderClock();
    return renderHome();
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
    const problem = await S.getMeta('lastProblem');
    const recent = (await S.getAll('entries')).filter(e => e.ownerId === user.id).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)).slice(0, 3);
    const waiting = sum.queued + sum.photosWaiting + sum.shiftsWaiting;
    const openShift = user.canClock ? (await myShifts()).find(s => !s.clockOut) : null;

    if (seq !== renderSeq) return;
    view.innerHTML = `
      <h1>Hello, ${esc(user.name.split(' ')[0])}</h1>
      ${user.canClock ? `<a class="clock-status ${openShift ? 'clock-status--on' : ''}" href="#/clock">${openShift ? `Clocked in at ${esc(shiftBusiness(openShift))} since ${esc(clockTime(openShift.clockIn))}` : 'Not clocked in · Clock in'}</a>` : ''}
      <a class="big-button" href="#/new">＋ New business report</a>
      <section class="card sync-card" aria-labelledby="sync-h">
        <h2 id="sync-h">Sending</h2>
        ${waiting ? `<p><strong>${sum.queued} ${sum.queued === 1 ? 'entry' : 'entries'}</strong>, <strong>${sum.photosWaiting} ${sum.photosWaiting === 1 ? 'photo' : 'photos'}</strong>${sum.shiftsWaiting ? ` and <strong>${sum.shiftsWaiting} clock ${sum.shiftsWaiting === 1 ? 'time' : 'times'}</strong>` : ''} waiting to send.</p>` : '<p>Everything is sent.</p>'}
        ${sum.conflicts ? `<p class="warn-text">${sum.conflicts} ${sum.conflicts === 1 ? 'entry needs' : 'entries need'} your choice. <a href="#/entries">See entries</a></p>` : ''}
        ${sum.invalid ? `<p class="warn-text">${sum.invalid} ${sum.invalid === 1 ? 'entry needs' : 'entries need'} fixing. <a href="#/entries">See entries</a></p>` : ''}
        ${problem && waiting ? `<p class="warn-text">${esc(problem)}</p>` : ''}
        <p class="muted">Last synced ${esc(ago(lastSync))}. Entries send automatically when there is signal.</p>
        ${signedOut ? `<p class="warn-text">Your sign-in has expired. Your entries are safe on this phone.</p><a class="button" href="/login?next=/app/">Sign in to send</a>` : `<button class="button button--quiet" type="button" data-sync>Sync now</button>`}
      </section>
      ${recent.length ? `<h2>Recent</h2><ul class="entry-list">${recent.map(entryItem).join('')}</ul>` : ''}
      <p class="signed-in muted">Signed in as ${esc(user.name)} · ${esc(user.roleLabel)}${user.pillarName ? ` · ${esc(user.pillarName)}` : ''}<br>
        <button class="link" type="button" data-signout>Sign out</button></p>`;
  }

  function entryItem(entry) {
    const [label, tone] = stateLabel(entry);
    return `<li><a href="#/entry/${entry.clientId}">
      <span class="entry-title">${esc(businessName(entry))}</span>
      <span class="muted">${esc(monthName(entry.data.periodMonth))} · ${entry.data.employees == null ? 'hours from clock-ins' : `${esc(entry.data.employees)} employees`} · ${esc(money(entry.data.monthlyRevenue))}</span>
      <span class="chip chip--${tone}">${esc(label)}</span></a></li>`;
  }

  // ── My entries ────────────────────────────────────────────────────────────

  async function renderList() {
    const seq = renderSeq;
    const entries = (await S.getAll('entries')).filter(e => e.ownerId === user.id).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
    if (seq !== renderSeq) return;
    view.innerHTML = `<h1>My entries</h1>
      ${entries.length ? `<ul class="entry-list">${entries.map(entryItem).join('')}</ul>` : '<p>No entries yet. <a href="#/new">Record one</a>.</p>'}`;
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
    view.innerHTML = `
      <p><a href="#/entries">← My entries</a></p>
      <h1>${esc(businessName(entry))}</h1>
      <p><span class="chip chip--${tone}">${esc(label)}</span></p>
      ${entry.server && entry.server.reviewNote ? `<p class="card"><strong>Reviewer’s note:</strong> ${esc(entry.server.reviewNote)}</p>` : ''}
      ${entry.state === 'invalid' ? `<div class="alert" role="alert"><p>The server couldn’t accept this entry:</p><ul>${(entry.errors || []).map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
      ${entry.state === 'conflict' ? `<p class="alert">Someone else changed this entry before yours was sent. <a href="#/conflict/${entry.clientId}">Choose which version to keep</a></p>` : ''}
      <dl class="facts">
        <div><dt>Month covered</dt><dd>${esc(monthName(d.periodMonth))}</dd></div>
        <div><dt>Employees</dt><dd>${esc(d.employees)}</dd></div>
        <div><dt>Hours worked</dt><dd>${esc(d.hoursWorked)}</dd></div>
        <div><dt>Revenue</dt><dd>${esc(money(d.monthlyRevenue))}</dd></div>
        <div><dt>Visit date</dt><dd>${esc(d.entryDate)}</dd></div>
        <div><dt>Location</dt><dd>${d.latitude == null ? 'Not recorded' : `${Number(d.latitude).toFixed(4)}, ${Number(d.longitude).toFixed(4)}`}</dd></div>
      </dl>
      ${d.hoursFrom === 'clock' && entry.state === 'queued' ? '<p class="muted small">Employees and hours are filled in from clock-ins when this report is sent.</p>' : ''}
      ${d.workers && d.workers.length ? `<h2>Who worked</h2><ul class="worker-summary">${d.workers.map(w => `<li><span>${esc(w.name)}</span><span>${esc(w.hours)} h</span></li>`).join('')}</ul>` : ''}
      ${d.note ? `<p>${esc(d.note)}</p>` : ''}
      ${photos.length ? `<h2>Photos</h2><ul class="photo-strip">${photos.map(p => `<li>${p.thumb ? `<img src="${URL.createObjectURL(p.thumb)}" alt="Photo${p.peopleShown ? ' of ' + esc(p.consents.map(c => c.personName).join(', ')) : ''}" width="96" height="96">` : ''}
        <span class="small muted">${p.complete ? 'Sent' : `${Math.round(((p.uploaded || 0) / p.size) * 100)}% sent`}</span></li>`).join('')}</ul>` : ''}
      ${canEdit ? `<a class="button" href="#/edit/${entry.clientId}">Edit</a>` : ''}
      ${entry.photoSummary && entry.photoSummary.length ? '<p class="muted small">Recorded on another phone. Edit it there.</p>' : ''}`;
  }

  function renderMissing() {
    const seq = renderSeq;
    if (seq !== renderSeq) return;
    view.innerHTML = '<h1>Not found</h1><p>That entry isn’t on this phone. <a href="#/entries">My entries</a></p>';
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
      view.innerHTML = '<h1>Time clock</h1><p>Only Staff accounts clock in. Managers and Admins see everyone’s shifts on the admin site’s Time clock screen.</p>';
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
    view.innerHTML = `
      <h1>Time clock</h1>
      ${open ? `
        <section class="card clock-card clock-card--on" aria-live="polite">
          <p class="clock-label">You’re clocked in at</p>
          <p class="clock-business">${esc(shiftBusiness(open))}</p>
          <p>Since ${esc(clockTime(open.clockIn))} · <strong data-elapsed="${esc(open.clockIn)}">${esc(hoursText(now - new Date(open.clockIn)))}</strong></p>
          <button class="big-button" type="button" data-clock-out="${esc(open.clientId)}">Clock out</button>
        </section>` : businesses.length ? `
        <section class="card clock-card">
          <label>Where are you working?
            <select id="clock-business">${businesses.map(b => `<option value="${b.id}" ${Number(last) === Number(b.id) ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
          <button class="big-button" type="button" data-clock-in>Clock in</button>
        </section>` : '<p class="alert">This phone doesn’t have the list of businesses yet. Connect once to download it.</p>'}
      <dl class="facts">
        <div><dt>This week</dt><dd>${esc(hoursText(week * 3600000))}</dd></div>
        <div><dt>This month</dt><dd>${esc(hoursText(month * 3600000))}</dd></div>
      </dl>
      <p class="muted small">Works without signal: times are saved on this phone and sent later. You can’t change a shift once it’s recorded. If you forgot to clock in or out, ask a manager to fix it.</p>
      ${shifts.length ? `<h2>Recent shifts</h2><ul class="shift-list">${shifts.slice(0, 20).map(s => {
        const [label, tone] = shiftState(s);
        return `<li>
          <span class="shift-main"><strong>${esc(clockDay(s.clockIn))}</strong> · ${esc(shiftBusiness(s))}</span>
          <span class="muted">${esc(clockTime(s.clockIn))} – ${s.clockOut ? esc(clockTime(s.clockOut)) : 'now'}${s.clockOut ? ` · ${esc(hoursText(shiftHours(s) * 3600000))}` : ''}</span>
          <span class="chip chip--${tone}">${esc(label)}</span>
          ${s.state === 'invalid' ? `<span class="warn-text small">${esc((s.errors || []).join(' '))}</span>` : ''}
        </li>`;
      }).join('')}</ul>` : ''}`;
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
    ['Month covered', e => monthName(e.periodMonth)],
    ['Visit date', e => e.entryDate],
    ['Employees', e => e.employees],
    ['Hours worked', e => e.hoursWorked],
    ['Revenue', e => money(e.monthlyRevenue)],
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
    view.innerHTML = `
      <p><a href="#/entry/${clientId}">← Back</a></p>
      <h1>Choose a version</h1>
      <p>This entry was changed somewhere else (another phone or the admin site) before your changes were sent. Nothing has been lost: pick the version to keep. Differences are highlighted.</p>
      <table class="compare"><thead><tr><th></th><th scope="col">Your version</th><th scope="col">Version on the server</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="actions">
        <button class="button" type="button" data-keep="mine" data-id="${clientId}">Keep mine</button>
        <button class="button button--quiet" type="button" data-keep="server" data-id="${clientId}">Keep the server’s</button>
      </div>`;
  }

  // ── New / edit entry form ─────────────────────────────────────────────────

  async function renderForm(clientId) {
    const seq = renderSeq;
    reference = (await S.getMeta('reference')) || reference;
    if (!reference || !reference.businesses.length) {
      if (seq !== renderSeq) return;
      view.innerHTML = '<h1>New business report</h1><p class="alert">This phone doesn’t have the list of businesses yet. Connect once to download it, then you can record without signal.</p>';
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
    const options = reference.businesses
      .map(b => `<option value="${b.id}" ${Number(d.businessId) === Number(b.id) ? 'selected' : ''}>${esc(b.name)}${b.province ? ` (${esc(b.province)})` : ''}</option>`)
      .join('');
    if (seq !== renderSeq) return;
    view.innerHTML = `
      <h1>${clientId ? 'Edit report' : 'New business report'}</h1>
      <div id="form-errors" class="alert" role="alert" tabindex="-1" hidden></div>
      <form id="entry-form" class="form" novalidate>
        <label>Business
          <select name="businessId" required><option value="">Choose a business</option>${options}</select></label>
        <label>Month these numbers cover
          <input type="month" name="periodMonth" value="${esc(d.periodMonth)}" max="${thisMonth()}" required></label>
        <div class="card info">
          <strong>Employees and hours</strong>
          <p class="small">Filled in automatically from everyone’s clock-ins at this business for the month. If someone forgot to clock in or out, a manager corrects it on the Time clock screen and this report updates.</p>
        </div>
        <label>Revenue this month (SI$)
          <input type="number" name="monthlyRevenue" inputmode="decimal" min="0" step="0.01" value="${esc(d.monthlyRevenue)}" required></label>
        <label>Visit date
          <input type="date" name="entryDate" value="${esc(d.entryDate)}" max="${today()}" required></label>

        <fieldset class="photos">
          <legend>Photos <span class="hint">Optional. Up to 6.</span></legend>
          <div id="photo-list"></div>
          <label class="button button--quiet file-button">＋ Add photo
            <input type="file" accept="image/*" capture="environment" multiple data-add-photo class="sr-only"></label>
        </fieldset>

        <label>Note <span class="hint">Optional</span>
          <textarea name="note" rows="3" maxlength="1000">${esc(d.note)}</textarea></label>

        <p id="gps" class="muted small" aria-live="polite"></p>
        <button class="big-button" type="submit">Save on this phone</button>
        <p class="muted small">Saving works without signal. It sends automatically later.</p>
      </form>`;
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
      box.textContent = draft.data.latitude == null ? 'No location recorded.' : 'Location kept from the original report.';
      return;
    }
    const g = draft.gps || {};
    box.innerHTML =
      g.status === 'ok'
        ? `📍 Location recorded (within ${Math.round(g.accuracy)} m).`
        : g.status === 'finding'
          ? '📍 Finding location…'
          : '📍 Couldn’t get a location. The report will still be saved. <button class="link" type="button" data-retry-gps>Try again</button>';
  }

  // Photos are shrunk on the phone before saving: about 100–200 KB each
  // instead of 3–5 MB, which saves storage, data and upload time.
  const MAX_SIDE = 1280;
  async function shrink(file, maxSide, quality) {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close && bitmap.close();
    return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  }

  async function addPhotos(files) {
    for (const file of files) {
      if (draft.photos.length >= 6) {
        toast('Up to 6 photos per report.');
        break;
      }
      try {
        const blob = await shrink(file, MAX_SIDE, 0.72);
        const thumb = await shrink(blob, 200, 0.6);
        draft.photos.push({ photoId: S.uuid(), blob, thumb, size: blob.size, peopleShown: null, consents: [] });
      } catch {
        toast('That file couldn’t be read as a photo.');
      }
    }
    renderPhotos();
  }

  function renderPhotos() {
    const list = document.getElementById('photo-list');
    if (!list) return;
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
          <img src="${URL.createObjectURL(p.thumb)}" alt="Photo ${i + 1}" width="96" height="96">
          <div>
            <p class="small muted">Photo ${i + 1} · ${Math.round(p.size / 1024)} KB</p>
            <fieldset class="inline-choice"><legend>Are there people in this photo?</legend>
              <label><input type="radio" name="people-${i}" value="yes" ${p.peopleShown === true ? 'checked' : ''} data-people> Yes</label>
              <label><input type="radio" name="people-${i}" value="no" ${p.peopleShown === false ? 'checked' : ''} data-people> No</label>
            </fieldset>
            ${p.peopleShown ? `${people}<button class="button button--quiet button--small" type="button" data-add-person>＋ Add a person</button>` : ''}
            <button class="link danger" type="button" data-remove-photo>Remove photo</button>
          </div>
        </div>`;
      })
      .join('');
  }

  /** Copy the form's values into the draft (so photo re-renders don't lose typing). */
  function readForm() {
    const form = document.getElementById('entry-form');
    const f = new FormData(form);
    const num = name => (f.get(name) === '' ? null : Number(f.get(name)));
    Object.assign(draft.data, {
      businessId: f.get('businessId') ? Number(f.get('businessId')) : null,
      periodMonth: f.get('periodMonth'),
      entryDate: f.get('entryDate'),
      monthlyRevenue: num('monthlyRevenue'),
      note: String(f.get('note') || '').trim(),
    });
    draft.data.hoursFrom = 'clock'; // the server fills in employees and hours from clock-ins
  }

  /** The same rules the server checks (lib/entries.js), in plain words. */
  function problems() {
    const d = draft.data;
    const list = [];
    if (!d.businessId) list.push('Choose a business.');
    if (!d.periodMonth) list.push('Choose the month these numbers cover.');
    if (!Number.isFinite(d.monthlyRevenue) || d.monthlyRevenue < 0) list.push('Enter this month’s revenue in SI$ (0 or more).');
    if (!d.entryDate) list.push('Enter the visit date.');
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
      entryType: 'business_metrics',
      recordedAt: (entry.data && entry.data.recordedAt) || now,
      latitude: draft.entry ? draft.data.latitude : gps.status === 'ok' ? gps.latitude : null,
      longitude: draft.entry ? draft.data.longitude : gps.status === 'ok' ? gps.longitude : null,
      gpsAccuracy: draft.entry ? draft.data.gpsAccuracy : gps.status === 'ok' ? Math.round(gps.accuracy) : null,
    };
    Object.assign(entry, { state: 'queued', changeId: S.uuid(), errors: null, updatedAt: now });
    const photos = draft.photos.map(p => ({ ...p, consents: p.consents.map(c => ({ ...c, personName: c.personName.trim(), guardianName: c.isChild ? c.guardianName.trim() : '' })) }));
    await S.saveEntry(entry, photos);
    draft = null;
    location.hash = '#/';
    toast(navigator.onLine ? 'Saved. Sending now…' : 'Saved on this phone. It will send when there is signal.');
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
    if (t.matches('[data-add-photo]')) {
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
    if (sum.queued || sum.photosWaiting) {
      toast('Some entries haven’t been sent yet. Sync before signing out so nothing is lost.');
      return;
    }
    try {
      const token = await S.freshToken();
      await fetch('/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': token } });
    } catch {
      toast('You need signal to sign out.');
      return;
    }
    await S.forgetUser(user.id);
    location.href = '/login?next=/app/';
  }

  // ── Syncing triggers ──────────────────────────────────────────────────────

  async function requestSync() {
    // Background Sync lets Android send entries when signal returns, even if
    // the app has been closed. Where it isn't supported, the timer below does it.
    try {
      const reg = await navigator.serviceWorker.ready;
      if (reg.sync) await reg.sync.register('srca-sync');
    } catch {
      /* not supported */
    }
    if (navigator.onLine) S.run();
  }

  async function refreshIfIdle() {
    if (!user || onFormScreen()) return; // never redraw a form someone is typing in
    reference = (await S.getMeta('reference')) || reference;
    route();
  }

  window.addEventListener('srca-sync-end', refreshIfIdle);
  window.addEventListener('srca-progress', () => /^#\/entry\//.test(location.hash) && refreshIfIdle());
  if ('BroadcastChannel' in window) new BroadcastChannel('srca-field').onmessage = e => e.data.type === 'sync-end' && refreshIfIdle();
  window.addEventListener('online', () => (showNet(), S.run()));
  window.addEventListener('offline', showNet);
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && navigator.onLine && S.run());
  setInterval(async () => {
    if (!navigator.onLine || !user) return;
    const sum = await S.summary(user.id);
    if (sum.queued || sum.photosWaiting || sum.shiftsWaiting) S.run();
  }, 30000);

  // ── Start ─────────────────────────────────────────────────────────────────

  async function start() {
    showNet();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
    user = await S.getMeta('user');
    reference = await S.getMeta('reference');
    if (!user) {
      // First visit on this phone: we need to know who is signed in.
      const result = await S.run();
      user = await S.getMeta('user');
      if (!user) {
        if (result.signedOut) return location.replace('/login?next=/app/');
        view.innerHTML = '<h1>SRCA Field</h1><p class="alert">Connect to the internet once to sign in. After that, the app works without signal.</p>';
        return;
      }
      reference = await S.getMeta('reference');
    }
    route();
    if (navigator.onLine) S.run();
  }

  start();
})();
