import Stripe from 'stripe';

async function getCredentials() {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('STRIPE_SECRET_KEY is not set');
  }
  return {
    // Q357: the plain name only; a VITE_-prefixed name could be baked into the client bundle and skip the checks below.
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    secretKey,
  };
}

export async function getUncachableStripeClient() {
  const { secretKey } = await getCredentials();
  return new Stripe(secretKey);
}

// Q357: a key's mode from its prefix. Unknown → null (no mode check).
function publishableMode(key: string): 'live' | 'test' | null {
  if (key.startsWith('pk_live_')) return 'live';
  if (key.startsWith('pk_test_')) return 'test';
  return null;
}

function secretMode(key: string): 'live' | 'test' | null {
  if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) return 'live';
  if (key.startsWith('sk_test_') || key.startsWith('rk_test_')) return 'test';
  return null;
}

export async function getStripePublishableKey() {
  const { publishableKey: rawPublishableKey, secretKey } = await getCredentials();
  // Q357: stray spaces around the pasted value are dropped before any check;
  // all-whitespace counts as unset ('').
  const publishableKey = rawPublishableKey.trim();
  // Q349: this value is served on a public endpoint, and a secret key once got
  // there through a mis-set variable. Anything that isn't a pk_ key is refused
  // (no fallback to the other variable). The error never carries the value or
  // any part of it.
  if (publishableKey !== '' && !publishableKey.startsWith('pk_')) {
    const err = new Error('The publishable key variable does not hold a pk_ key') as Error & { code: string };
    err.code = 'publishable_key_not_pk';
    throw err;
  }
  // Q357: a live publishable key with a test secret (or the other way round)
  // is refused. Both modes must be known; the error carries neither value.
  const pkMode = publishableMode(publishableKey);
  // Q361: the mode is read from the trimmed secret, so a pasted value with a
  // stray space still gets the check. The value handed to the SDK is unchanged.
  const skMode = secretMode(secretKey.trim());
  if (pkMode && skMode && pkMode !== skMode) {
    const err = new Error('The publishable key and the secret key are for different modes') as Error & { code: string };
    err.code = 'publishable_key_mode_mismatch';
    throw err;
  }
  return publishableKey;
}

export async function getStripeSecretKey() {
  const { secretKey } = await getCredentials();
  return secretKey;
}
