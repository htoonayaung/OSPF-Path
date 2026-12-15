import crypto from 'node:crypto';

const EPHEMERAL_VAULT_KEY = crypto.randomBytes(32);

function getVaultMasterKey(): Buffer {
  const raw = process.env.VAULT_MASTER_KEY?.trim();
  if (raw && raw.length >= 16) {
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  return EPHEMERAL_VAULT_KEY;
}

export function isPersistentVaultKeyConfigured(): boolean {
  const raw = process.env.VAULT_MASTER_KEY?.trim();
  return Boolean(raw && raw.length >= 16);
}

export function encryptVaultSecret(plaintext: string): string {
  const key = getVaultMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptVaultSecret(ciphertext: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted vault format');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = getVaultMasterKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
