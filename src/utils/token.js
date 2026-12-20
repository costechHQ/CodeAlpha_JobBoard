import { createHash, randomBytes } from 'node:crypto';

export const SESSION_DAYS = 7;

// 32 random bytes = 256 bits: impossible to guess
export function newToken() {
  return randomBytes(32).toString('base64url');
}

// Only this hash is saved. A token is already random, so a quick hash is enough.
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
