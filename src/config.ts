import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_API_URL = 'https://zliptal.com';

export interface Credentials {
  apiUrl: string;
  token: string;
  workspaceId: string;
  scopes: string[];
  keyId?: string;
  savedAt: string;
}

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ZLIPTAL_CONFIG_DIR) return env.ZLIPTAL_CONFIG_DIR;
  if (process.platform === 'win32' && env.APPDATA) return path.join(env.APPDATA, 'zliptal');
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'zliptal');
}

export function credentialsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(configDir(env), 'credentials.json');
}

export function readCredentials(env: NodeJS.ProcessEnv = process.env): Credentials | null {
  try {
    const raw = JSON.parse(fs.readFileSync(credentialsPath(env), 'utf8'));
    if (typeof raw?.token === 'string' && typeof raw?.apiUrl === 'string') return raw as Credentials;
  } catch {
    /* missing or unreadable: treated as logged out */
  }
  return null;
}

/** Writes the file readable by the owner only. The token is never printed or logged. */
export function writeCredentials(creds: Credentials, env: NodeJS.ProcessEnv = process.env): string {
  const file = credentialsPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(creds, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* not supported on this filesystem */
  }
  return file;
}

export function clearCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    fs.unlinkSync(credentialsPath(env));
    return true;
  } catch {
    return false;
  }
}

export interface Resolved {
  apiUrl: string;
  token: string | null;
  /** Where the token came from, for `whoami`. */
  source: 'env' | 'file' | 'none';
  creds: Credentials | null;
}

/** `ZLIPTAL_API_KEY` wins over the saved login, so CI and containers need no file. */
export function resolveAuth(env: NodeJS.ProcessEnv = process.env): Resolved {
  const creds = readCredentials(env);
  const apiUrl = (env.ZLIPTAL_API_URL || creds?.apiUrl || DEFAULT_API_URL).replace(/\/+$/, '');
  if (env.ZLIPTAL_API_KEY) return { apiUrl, token: env.ZLIPTAL_API_KEY, source: 'env', creds };
  if (creds) return { apiUrl, token: creds.token, source: 'file', creds };
  return { apiUrl, token: null, source: 'none', creds: null };
}
