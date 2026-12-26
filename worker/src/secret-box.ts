// Encrypts sign-in tokens before they go in the database (AES-GCM), keyed by a
// Worker secret. Used by the Instagram and Google Calendar connections.

export interface Sealed { ciphertext: string; iv: string }

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function importKey(secret: string | undefined, name: string): Promise<CryptoKey> {
  const trimmed = (secret ?? '').trim();
  if (trimmed.length < 32) throw new Error(`${name} is missing or shorter than 32 characters`);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(trimmed));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** `name` is only used in the error when the secret isn't set. */
export async function seal(text: string, secret: string | undefined, name: string): Promise<Sealed> {
  const key = await importKey(secret, name);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
  return { ciphertext: toBase64(new Uint8Array(data)), iv: toBase64(iv) };
}

export async function unseal(sealed: Sealed, secret: string | undefined, name: string): Promise<string> {
  const key = await importKey(secret, name);
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(sealed.iv) }, key, fromBase64(sealed.ciphertext));
  return new TextDecoder().decode(data);
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}
