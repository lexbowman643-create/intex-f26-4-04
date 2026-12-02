const express = require('express');
const path = require('path');
const router = express.Router();
// Outside /app/: an old service worker cannot intercept this recovery page.
router.get('/field-migration.js', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, '../public/field-migration.js'));
});
router.get('/field-migration', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  const importing = req.site === 'staff' || !req.site;
  res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Move SRCA field data</title>
  <script src="/field-migration.js" defer></script><h1>Move SRCA field data</h1>
  <p>Keep the old app and its storage until all records and photos are confirmed on the server. Close other field-app tabs before continuing.</p>
  <p>The backup contains private field records and photos. Keep it on your device; delete it only after verifying the transfer. Nothing is uploaded by this page.</p>
  <button id="export">Download field backup</button>
  ${importing ? '<p>First <a href="/login?next=/field-migration">sign in as the original field worker</a>. Import into an empty staff field app before opening it.</p><label>Restore backup <input id="import" type="file" accept="application/json"></label><p><a href="/app/">Open field app and sync</a></p>' : '<p>After downloading, open the staff website’s /field-migration page in this browser and restore your backup there.</p>'}
  <p id="status" role="status"></p></html>`);
});
module.exports = router;
