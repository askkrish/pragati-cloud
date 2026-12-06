// Keys a community's administrator types in (the Claude key, the MSG91 key, the WhatsApp token) are
// stored encrypted with AES-256-GCM. The encryption key is derived from the installation's
// PRAGATI_SECRET with HKDF, under its own label, so it is never the same bytes as the sign-in code
// key. Changing PRAGATI_SECRET makes stored keys unreadable: they must then be typed in again.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from '../config.ts';

const key = Buffer.from(hkdfSync('sha256', config.secret, 'pragati-cloud', 'integration-secrets-v1', 32));

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored?.startsWith('v1:')) return null;
  try {
    const raw = Buffer.from(stored.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null; // a key from another installation, or after PRAGATI_SECRET changed
  }
}

// What a person sees of a stored key: its last four characters.
export const hintOf = (secret: string) => secret.slice(-4);
