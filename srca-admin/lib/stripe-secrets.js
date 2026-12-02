// Stripe credentials for the SRCA donation flow (Stripe Sandbox only).
//
// Resolution order:
//   1. Env var STRIPE_SECRET_KEY (local dev / test override). Never committed.
//   2. AWS Secrets Manager, secret named by STRIPE_SECRET_ARN, retrieved with the
//      Elastic Beanstalk EC2 instance role (least-privilege: GetSecretValue only).
//
// The webhook signing secret is separate: it lives either in the same Secrets
// Manager secret (key STRIPE_WEBHOOK_SECRET) or, if the user has only stored the
// API key so far, in env STRIPE_WEBHOOK_SECRET. It is read lazily and is never
// required for the app to boot (donations just can't verify webhooks until set).
//
// Never log keys. Never send them to the browser. Never commit them.
'use strict';

let cached = null;

function value(secretJson, key, envName) {
  if (process.env[envName]) return process.env[envName];
  if (!secretJson) return null;
  const parsed = typeof secretJson === 'string' ? JSON.parse(secretJson) : secretJson;
  return parsed[key] || null;
}

/** Fetch the Stripe secret value(s). Fail-open in dev, fail-fast in production. */
async function getStripeSecrets() {
  if (cached) return cached;
  let secretJson = null;
  const arn = process.env.STRIPE_SECRET_ARN;
  if (process.env.STRIPE_SECRET_KEY) {
    // Local dev / tests: key is already in the environment.
  } else if (arn) {
    const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
    const client = new SecretsManagerClient({ region: process.env.AWS_REGION || 'us-east-1' });
    const result = await client.send(new GetSecretValueCommand({ SecretId: arn }));
    if (!result.SecretString) throw new Error('Secrets Manager secret has no SecretString.');
    secretJson = result.SecretString;
  } else if (process.env.NODE_ENV === 'production') {
    throw new Error('STRIPE_SECRET_ARN (or STRIPE_SECRET_KEY) is required in production for donations.');
  }
  cached = {
    secretKey: value(secretJson, 'STRIPE_SECRET_KEY', 'STRIPE_SECRET_KEY'),
    webhookSecret: value(secretJson, 'STRIPE_WEBHOOK_SECRET', 'STRIPE_WEBHOOK_SECRET'),
  };
  return cached;
}

module.exports = { getStripeSecrets };
