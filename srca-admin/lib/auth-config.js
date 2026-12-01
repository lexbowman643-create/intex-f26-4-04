// Passwordless shortcuts are local-only. Hosted testing still requires a password.
module.exports = {
  demoLogin: process.env.NODE_ENV !== 'production' && process.env.DEV_LOGIN !== 'off',
  mfaTesting: process.env.MFA_TEST_MODE === 'on',
};
