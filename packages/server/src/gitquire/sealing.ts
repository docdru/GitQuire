import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export const MIN_SEAL_SECRET_LENGTH = 32;

export interface SealedText {
  iv: string;
  tag: string;
  data: string;
}

export interface Sealer {
  seal(text: string, context: string): SealedText;
  open(sealed: SealedText, context: string): string | undefined;
}

export function isSealedText(value: unknown): value is SealedText {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.iv === 'string' &&
    typeof record.tag === 'string' &&
    typeof record.data === 'string'
  );
}

export function createSealer(secret: string, info: string): Sealer {
  if (secret.length < MIN_SEAL_SECRET_LENGTH) {
    throw new Error(`Sealing needs a secret of ${MIN_SEAL_SECRET_LENGTH}+ characters.`);
  }
  const masterKey = Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), info, 32),
  );
  return {
    seal(text, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return {
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
      };
    },
    open(sealed, context) {
      try {
        const decipher = createDecipheriv(
          'aes-256-gcm',
          masterKey,
          Buffer.from(sealed.iv, 'base64'),
        );
        decipher.setAAD(Buffer.from(context, 'utf8'));
        decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
        return Buffer.concat([
          decipher.update(Buffer.from(sealed.data, 'base64')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        return undefined;
      }
    },
  };
}
