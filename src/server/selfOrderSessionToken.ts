/**
 * Utilitas token sesi meja Self-Order berbasis Web Crypto standar (kompatibel
 * penuh di Node.js Express VPS maupun Edge Runtime).
 *
 * Token mentah (256-bit) HANYA dikirim sekali ke browser pemesan pertama dan
 * disimpan sebagai hash SHA-256 di database. Begitu tagihan PAID, CANCELLED,
 * atau meja di-reset kasir, hash di database dihapus sehingga token hangus.
 */

export const SELF_ORDER_SESSION_TTL_MS = 4 * 60 * 60 * 1000;

export function createSelfOrderSessionToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashSelfOrderSessionToken(rawToken: string): Promise<string> {
  const normalized = String(rawToken || '').trim();
  if (!normalized) return '';
  const encoded = new TextEncoder().encode(normalized);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeHexEquals(leftHash: string, rightHash: string): boolean {
  const a = String(leftHash || '');
  const b = String(rightHash || '');
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifySelfOrderSessionToken(
  rawToken: string,
  expectedHash: string | null | undefined,
  expiresAtIso?: string | null,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!rawToken || !expectedHash) return false;
  if (expiresAtIso) {
    const exp = Date.parse(expiresAtIso);
    if (Number.isFinite(exp) && exp <= nowMs) return false;
  }
  const actualHash = await hashSelfOrderSessionToken(rawToken);
  return constantTimeHexEquals(actualHash, expectedHash);
}
