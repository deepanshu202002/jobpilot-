import crypto from 'node:crypto';
import type { SessionRepository, SettingsRepository } from '@jobpilot/db';

const PASSCODE_SETTING_KEY = 'auth_passcode_hash';
export const SESSION_COOKIE_NAME = 'jobpilot_session';

interface StoredPasscodeHash {
  salt: string;
  hash: string;
}

export function generateRandomPasscode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  let code = '';
  for (let i = 0; i < bytes.length; i++) {
    code += alphabet[bytes[i]! % alphabet.length];
  }
  return code;
}

function hashPasscode(passcode: string, salt: string): string {
  return crypto.scryptSync(passcode, salt, 64).toString('hex');
}

export function ensurePasscodeInitialized(settingsRepo: SettingsRepository): string | null {
  const existing = settingsRepo.get<StoredPasscodeHash>(PASSCODE_SETTING_KEY);
  if (existing) {
    return null;
  }
  const passcode = generateRandomPasscode();
  const salt = crypto.randomBytes(16).toString('hex');
  settingsRepo.set<StoredPasscodeHash>(PASSCODE_SETTING_KEY, {
    salt,
    hash: hashPasscode(passcode, salt),
  });
  return passcode;
}

export function resetPasscode(
  settingsRepo: SettingsRepository,
  sessionRepo: SessionRepository,
): string {
  const passcode = generateRandomPasscode();
  const salt = crypto.randomBytes(16).toString('hex');
  settingsRepo.set<StoredPasscodeHash>(PASSCODE_SETTING_KEY, {
    salt,
    hash: hashPasscode(passcode, salt),
  });
  sessionRepo.deleteAll();
  return passcode;
}

export function verifyPasscode(passcode: string, settingsRepo: SettingsRepository): boolean {
  const stored = settingsRepo.get<StoredPasscodeHash>(PASSCODE_SETTING_KEY);
  if (!stored) return false;
  const computed = Buffer.from(hashPasscode(passcode, stored.salt), 'hex');
  const expected = Buffer.from(stored.hash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}
