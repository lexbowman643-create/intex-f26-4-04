// Password hashing with scrypt (built into Node).
//
// Decision: scrypt is memory-hard, so stolen hashes are expensive to crack,
// and it needs no native build step on Elastic Beanstalk (bcrypt does).
// Stored format: scrypt$<salt hex>$<hash hex>

const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const KEY_LENGTH = 64;
const MIN_LENGTH = 12;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const [, saltHex, hashHex] = stored.split('$');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(String(password), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

// A hash of a random password, compared against when the email is unknown so
// that a wrong email takes as long as a wrong password (no account probing).
let dummyHash;
async function dummyVerify(password) {
  dummyHash = dummyHash || (await hashPassword(crypto.randomBytes(16).toString('hex')));
  await verifyPassword(password, dummyHash);
  return false;
}

/**
 * Length beats complexity rules (NIST SP 800-63B), so we require 12+
 * characters and block a few obvious choices rather than demanding symbols.
 */
function passwordProblem(password, email = '') {
  if (typeof password !== 'string' || password.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
  if (password.length > 200) return 'Use 200 characters or fewer.';
  const lower = password.toLowerCase();
  if (email && lower.includes(email.split('@')[0].toLowerCase())) return 'Don’t include your email name in the password.';
  if (/^(.)\1+$/.test(password) || ['password1234', '123456789012', 'qwertyuiopas'].includes(lower)) return 'That password is too easy to guess.';
  return null;
}

/** A readable temporary password an admin can pass on, e.g. "tide-coral-7342-reef". */
function temporaryPassword() {
  const words = ['tide', 'reef', 'coral', 'palm', 'canoe', 'shell', 'lagoon', 'island', 'harbor', 'rain', 'garden', 'school'];
  const pick = () => words[crypto.randomInt(words.length)];
  return `${pick()}-${pick()}-${crypto.randomInt(1000, 10000)}-${pick()}`;
}

module.exports = { hashPassword, verifyPassword, dummyVerify, passwordProblem, temporaryPassword, MIN_LENGTH };
