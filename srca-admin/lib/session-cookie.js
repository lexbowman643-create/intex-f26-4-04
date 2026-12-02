const production = process.env.NODE_ENV === 'production';
module.exports = {
  offlineLock: 'srca-offline-locked',
  name: production ? '__Host-srca.sid' : 'srca.sid',
  options: { httpOnly: true, secure: production, sameSite: 'lax', path: '/' },
};
