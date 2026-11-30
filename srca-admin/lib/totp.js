// Time-based one-time passwords (RFC 6238), the codes shown by apps such as
// Google Authenticator or Microsoft Authenticator.
//
// Decision: implemented with Node's built-in crypto instead of a library. It is
// about 40 lines, has no dependencies to keep patched, and every team member
// can read exactly how MFA works for the handoff.
//
// Note for SRCA: authenticator apps work fully offline, which matters for
// staff outside Honiara. SMS codes would cost money and need signal.

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;

/** A new random 160-bit secret, base32-encoded (the format authenticator apps expect). */
function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function base32Encode(buffer) {
  let bits = '';
  for (const byte of buffer) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < bits.length; i += 5) out += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}

function base32Decode(text) {
  const clean = text.replace(/=+$/, '').replace(/\s/g, '').toUpperCase();
  let bits = '';
  for (const char of clean) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) throw new Error('Invalid base32 secret');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** The code for a given 30-second step number. */
function codeAt(secret, counter) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(message).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const number = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return String(number).padStart(DIGITS, '0');
}

/**
 * Check a code. Accepts one step either side of now, because phone clocks
 * drift. Returns the matched step number (store it to block reuse of the same
 * code), or null if the code is wrong.
 */
function verify(secret, code, lastUsedCounter = -1) {
  if (!/^\d{6}$/.test(String(code || '').trim())) return null;
  const now = Math.floor(Date.now() / 1000 / STEP_SECONDS);
  for (const counter of [now - 1, now, now + 1]) {
    if (counter <= lastUsedCounter) continue; // replay protection
    const expected = Buffer.from(codeAt(secret, counter));
    const given = Buffer.from(String(code).trim());
    if (crypto.timingSafeEqual(expected, given)) return counter;
  }
  return null;
}

/** The otpauth:// link that the setup QR code encodes. */
function otpauthUrl(secret, email, issuer = 'SRCA Staff') {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

module.exports = { generateSecret, verify, otpauthUrl, codeAt, STEP_SECONDS };
