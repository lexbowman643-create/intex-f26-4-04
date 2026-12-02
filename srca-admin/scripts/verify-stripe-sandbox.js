// Creates two pending TEST Checkout sessions; never enters card details or charges.
require('../lib/env');
const db = require('../lib/db');
const stripe = require('../lib/stripe');
const donations = require('../lib/donations');
(async () => {
  if (!stripe.ready || !stripe.testMode || !db.configured) throw new Error('Configure both sandbox credentials and the existing database first');
  const balance = await stripe.request('/balance');
  if (balance.livemode !== false) throw new Error('Stripe did not confirm sandbox mode; stopping');
  for (const frequency of ['one_time', 'monthly']) {
    const result = await donations.startCheckout({}, donations.cleanGift({ amount: 1, frequency }).gift);
    const url = new URL(result.url);
    if (url.hostname !== 'checkout.stripe.com' || !url.pathname.includes('cs_test_')) throw new Error('Unexpected sandbox Checkout URL');
    console.log(JSON.stringify({ frequency, sandbox: true, checkoutUrl: result.url }));
  }
})().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => db.pool?.end());
