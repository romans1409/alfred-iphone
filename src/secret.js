// Impronte da cui non si risale al segreto. La versione iPhone usa iphone/secret.js, che ha le stesse funzioni.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export async function hash(secret) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(secret, salt, 32).toString('hex')}`;
}

export async function matches(secret, stored) {
  const [salt, expected] = stored.split(':');
  return timingSafeEqual(scryptSync(String(secret), salt, 32), Buffer.from(expected, 'hex'));
}
