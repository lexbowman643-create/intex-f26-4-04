require('../lib/env');
const db = require('../lib/db');
const { reconcileSandboxDonation } = require('../lib/donation-reconcile');
(async () => {
  const id = Number(process.argv[2]);
  if (!db.configured || !Number.isSafeInteger(id) || id < 1) throw new Error('Configure the existing database and pass one donation ID: node srca-admin/scripts/reconcile-donation.js ID');
  console.log(JSON.stringify(await reconcileSandboxDonation(id)));
})().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => db.pool?.end());
