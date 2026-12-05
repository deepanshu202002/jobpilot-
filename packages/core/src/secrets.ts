import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '@jobpilot/shared';

const KEYCHAIN_SERVICE = 'jobpilot';
const KEYCHAIN_ACCOUNT = 'master-key';
const KEY_BYTES = 32;
const IV_BYTES = 12;

export type MasterKeySource = 'keytar' | 'env' | 'keyfile';

export interface MasterKeyResolution {
  key: Buffer;
  source: MasterKeySource;
}

interface KeytarLike {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
}

async function tryLoadKeytar(): Promise<KeytarLike | null> {
  try {
    const mod = (await import('keytar')) as unknown as {
      default?: KeytarLike;
    } & Partial<KeytarLike>;
    const candidate = mod.default ?? mod;
    if (
      typeof candidate.getPassword === 'function' &&
      typeof candidate.setPassword === 'function'
    ) {
      return candidate as KeytarLike;
    }
    return null;
  } catch {
    return null;
  }
}

function parseHexOrBase64Key(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === KEY_BYTES) {
    return b64;
  }
  // Derive deterministic 32-byte key from arbitrary passphrase if user supplied one
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export async function resolveMasterKey(options: {
  homeDir: string;
  envMasterKey?: string;
  disableKeytar?: boolean;
}): Promise<MasterKeyResolution> {
  if (options.envMasterKey && options.envMasterKey.trim().length > 0) {
    return {
      key: parseHexOrBase64Key(options.envMasterKey),
      source: 'env',
    };
  }

  if (!options.disableKeytar) {
    const keytar = await tryLoadKeytar();
    if (keytar) {
      try {
        let hexKey = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
        if (!hexKey) {
          hexKey = crypto.randomBytes(KEY_BYTES).toString('hex');
          await keytar.setPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, hexKey);
        }
        return {
          key: parseHexOrBase64Key(hexKey),
          source: 'keytar',
        };
      } catch {
        // Keychain daemon unavailable (e.g. headless Linux / CI); fall back to keyfile
      }
    }
  }

  fs.mkdirSync(options.homeDir, { recursive: true });
  const keyFile = path.join(options.homeDir, '.master.key');
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8');
    return {
      key: parseHexOrBase64Key(raw),
      source: 'keyfile',
    };
  }

  const generated = crypto.randomBytes(KEY_BYTES).toString('hex');
  fs.writeFileSync(keyFile, generated, { encoding: 'utf8', mode: 0o600 });
  return {
    key: Buffer.from(generated, 'hex'),
    source: 'keyfile',
  };
}

export class SecretsVault {
  private readonly key: Buffer;
  readonly source: MasterKeySource;

  constructor(key: Buffer, source: MasterKeySource = 'env') {
    if (key.length !== KEY_BYTES) {
      throw new AppError('INVALID_MASTER_KEY', 'Master key must be 32 bytes for AES-256-GCM', 500);
    }
    this.key = key;
    this.source = source;
  }

  static async create(options: {
    homeDir: string;
    envMasterKey?: string;
    disableKeytar?: boolean;
  }): Promise<SecretsVault> {
    const resolved = await resolveMasterKey(options);
    return new SecretsVault(resolved.key, resolved.source);
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new AppError('VAULT_DECRYPT_ERROR', 'Unsupported secret payload format', 500);
    }
    const [, ivHex, tagHex, cipherHex] = parts;
    if (!ivHex || !tagHex || !cipherHex) {
      throw new AppError('VAULT_DECRYPT_ERROR', 'Corrupted secret payload', 500);
    }
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const ciphertext = Buffer.from(cipherHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  }
}

const SENSITIVE_KEY_PATTERN =
  /(api[-_]?key|token|secret|password|passcode|otp|auth|cookie|credential)/i;

export function redactSecrets<T>(value: T, extraSecrets: readonly string[] = []): T {
  const nonEmptySecrets = extraSecrets.filter((s) => s.length >= 4);

  function redactString(str: string): string {
    let out = str;
    for (const s of nonEmptySecrets) {
      if (out.includes(s)) {
        out = out.split(s).join('[REDACTED]');
      }
    }
    return out;
  }

  function walk(node: unknown, keyName?: string): unknown {
    if (keyName && SENSITIVE_KEY_PATTERN.test(keyName)) {
      return '[REDACTED]';
    }
    if (typeof node === 'string') {
      return redactString(node);
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    if (node !== null && typeof node === 'object') {
      const result: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        result[k] = walk(v, k);
      }
      return result;
    }
    return node;
  }

  return walk(value) as T;
}
