import Stripe from 'stripe';

async function getCredentials() {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('STRIPE_SECRET_KEY is not set');
  }
  return {
    publishableKey: process.env.VITE_STRIPE_PUBLISHABLE_KEY || process.env.STRIPE_PUBLISHABLE_KEY || '',
    secretKey,
  };
}

export async function getUncachableStripeClient() {
  const { secretKey } = await getCredentials();
  return new Stripe(secretKey);
}

export async function getStripePublishableKey() {
  const { publishableKey } = await getCredentials();
  // Q349: this value is served on a public endpoint, and a secret key once got
  // there through a mis-set variable. Anything that isn't a pk_ key is refused
  // (no fallback to the other variable). The error never carries the value or
  // any part of it.
  if (publishableKey !== '' && !publishableKey.startsWith('pk_')) {
    const err = new Error('The publishable key variable does not hold a pk_ key') as Error & { code: string };
    err.code = 'publishable_key_not_pk';
    throw err;
  }
  return publishableKey;
}

export async function getStripeSecretKey() {
  const { secretKey } = await getCredentials();
  return secretKey;
}
