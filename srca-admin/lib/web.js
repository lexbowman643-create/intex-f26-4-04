// Small helpers shared by the admin screens.

const db = require('./db');

/**
 * Screens that store their data only in PostgreSQL (CRM, content, donor
 * updates, university board, settings). In demo mode (no database settings)
 * they explain how to connect one instead of failing.
 */
function requireDatabase(req, res, next) {
  if (db.configured) return next();
  res.render('needs-db', { title: 'Database needed' }); // a normal page explaining the setup, not an error
}

/** One-time message shown on the next page (after a redirect). */
function flash(req, type, message) {
  req.session.flash = { type, message };
}

/** Make the flash message available to the page, then clear it. */
function takeFlash(req, res, next) {
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  next();
}

/** Trimmed text from a form field, limited in length; '' if missing. */
const field = (value, max = 500) => String(value == null ? '' : value).trim().slice(0, max);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Whole business days (Mon–Fri) since a date. Public holidays aren't counted. */
function businessDaysSince(start, end = new Date()) {
  let days = 0;
  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  const stop = new Date(end);
  stop.setHours(0, 0, 0, 0);
  while (day < stop) {
    day.setDate(day.getDate() + 1);
    if (day.getDay() !== 0 && day.getDay() !== 6) days++;
  }
  return days;
}

module.exports = { requireDatabase, flash, takeFlash, field, EMAIL, businessDaysSince };
