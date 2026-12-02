// Test helpers for emailed sign-in codes. Servers print each code as
// "code for <email>: 123456" (local log, or the fake mailer below).
function latestCode(output, email) {
  const all = [...String(output).matchAll(/code for (\S+?): (\d{6})/g)].filter(m => m[1] === email);
  if (!all.length) throw new Error('No sign-in code printed for ' + email);
  return all.at(-1)[2];
}

/** Wait (up to 5 s) for a code printed after position `from` in the output. */
async function waitForCode(getOutput, email, from = 0) {
  for (let i = 0; i < 100; i++) {
    try { return latestCode(String(getOutput()).slice(from), email); } catch { await new Promise(r => setTimeout(r, 50)); }
  }
  return latestCode(String(getOutput()).slice(from), email);
}

/** Replace the real mailer with one that "sends" by printing the code. */
function fakeMailer() {
  const file = require.resolve('../../srca-admin/lib/mailer');
  const send = async ({ to, subject }) => {
    const code = (String(subject).match(/\d{6}/) || [])[0];
    if (code) console.log(`[test-mail] code for ${to}: ${code}`);
    return { status: 'sent' };
  };
  if (require.cache[file]) require.cache[file].exports.send = send;
  else require.cache[file] = { id: file, filename: file, loaded: true, exports: { send, configured: true } };
}

module.exports = { latestCode, waitForCode, fakeMailer };
