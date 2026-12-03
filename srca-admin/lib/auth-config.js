// Passwordless shortcuts are local-only. Hosted testing still requires a password.
module.exports = {
  mfaTesting: process.env.MFA_TEST_MODE === 'on',
};
