// Donations (admin only): totals, the list, and CSV export.

const express = require('express');
const donations = require('../lib/donations');
const audit = require('../lib/audit');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('donations.view'), requireDatabase);

const STATUSES = ['paid', 'pending', 'failed', 'cancelled', 'refunded'];

function filters(query) {
  const status = STATUSES.includes(query.status) ? query.status : null;
  const from = parseDate(query.from);
  const through = parseDate(query.to);
  const to = through ? new Date(through.getTime() + 86400000) : null;
  const params = new URLSearchParams();
  if (from) params.set('from', query.from);
  if (through) params.set('to', query.to);
  return { status, from, through, to, params };
}

router.get('/', async (req, res, next) => {
  try {
    const range = filters(req.query);
    const { status, from, to, params } = range;
    const [list, totals, sharing] = await Promise.all([
      donations.list({ status, from, to }),
      donations.totals({ status, from, to }),
      require('../lib/donation-sharing').analytics({ from, to }),
    ]);
    const link = (path, selectedStatus = status) => {
      const query = new URLSearchParams(params);
      if (selectedStatus) query.set('status', selectedStatus);
      return path + (query.size ? '?' + query : '');
    };
    res.render('donations', { title: 'Donations', list, totals, sharing, status, statuses: STATUSES,
      range, link, designations: donations.DESIGNATIONS });
  } catch (err) {
    next(err);
  }
});

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? d : null;
}

const csvCell = v => {
  let t = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
};

router.post('/export.csv', async (req, res, next) => {
  try {
    const { status, from, to } = filters(req.query);
    const rows = await donations.list({ status, from, to, limit: null });
    await audit.record(req, 'donations.export', { type: 'donations' }, { rows: rows.length, status, from, to });
    const cols = ['donation_id', 'paid_at', 'status', 'amount_cents', 'refunded_cents', 'net_cents', 'currency',
      'frequency', 'designation', 'donor_name', 'donor_email', 'contact_id', 'referral_id'];
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="srca-donations-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`﻿${[cols.join(','), ...rows.map(r => cols.map(c => csvCell(c === 'net_cents' ? (r.paid_at ? r.amount_cents - r.refunded_cents : null) : r[c])).join(','))].join('\r\n')}\r\n`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
