// Donations (admin only): totals, the list, and CSV export.

const express = require('express');
const donations = require('../lib/donations');
const audit = require('../lib/audit');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('donations.view'), requireDatabase);

const STATUSES = ['paid', 'pending', 'failed', 'cancelled', 'refunded'];

// Test (demo / Stripe test mode) and real gifts are never mixed in one view.
const view = req => (req.query.view === 'test' || (donations.testMode && req.query.view !== 'live') ? 'test' : 'live');

router.get('/', async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const test = view(req) === 'test';
    const [list, totals, sharing] = await Promise.all([donations.list({ status, test }), donations.totals(test), require('../lib/donation-sharing').analytics(test)]);
    res.render('donations', { title: 'Donations', list, totals, sharing, status, statuses: STATUSES, test, provider: donations.provider, testMode: donations.testMode, designations: donations.DESIGNATIONS });
  } catch (err) {
    next(err);
  }
});

const csvCell = v => {
  let t = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
};

router.post('/export.csv', async (req, res, next) => {
  try {
    const test = view(req) === 'test';
    const rows = await donations.list({ test });
    await audit.record(req, 'donations.export', { type: 'donations' }, { rows: rows.length, test });
    const cols = ['donation_id', 'paid_at', 'status', 'amount_cents', 'currency', 'frequency', 'designation', 'donor_name', 'donor_email', 'contact_id', 'provider', 'provider_payment_id', 'provider_invoice_id', 'refunded_cents', 'is_test', 'referral_id'];
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="srca-donations-${test ? 'test-' : ''}${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`﻿${[cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\r\n')}\r\n`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
