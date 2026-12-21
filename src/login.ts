import { spawn } from 'node:child_process';
import { ApiClient, sleep } from './api.js';
import { writeCredentials, type Credentials } from './config.js';
import { CliError } from './errors.js';

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

interface TokenResponse {
  token: string;
  scopes: string[];
  workspaceId: string;
  keyId: string;
}

export interface LoginOptions {
  apiUrl: string;
  scopes?: string[];
  clientName?: string;
  surface?: 'cli' | 'mcp';
  openBrowser?: boolean;
  /** Where to tell the user what to do. Defaults to stderr so JSON on stdout stays clean. */
  say?: (line: string) => void;
  /** Test hook. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
}

/**
 * Device login: no key is copied by hand. We show a short code, the user approves it in the browser
 * (choosing workspace and permissions), and we collect the key once. The key is stored 0600.
 */
export async function login(o: LoginOptions): Promise<Credentials> {
  const say = o.say ?? ((l: string) => process.stderr.write(l + '\n'));
  const wait = o.sleep ?? sleep;
  const client = new ApiClient({ baseUrl: o.apiUrl, fetch: o.fetch });

  const start = await client.post<DeviceCodeResponse>(
    '/oauth/device/code',
    { clientName: o.clientName ?? 'Zliptal CLI', surface: o.surface ?? 'cli', ...(o.scopes?.length ? { scopes: o.scopes } : {}) },
    { anonymous: true },
  );

  say('');
  say(`  Your code:  ${start.userCode}`);
  say(`  Open:       ${start.verificationUriComplete}`);
  say('');
  say('  Check the code matches in your browser, choose the workspace and permissions, then approve.');
  if (o.openBrowser !== false) openUrl(start.verificationUriComplete);
  say('  Waiting for approval…');

  let interval = Math.max(1, start.interval) * 1000;
  const deadline = Date.now() + start.expiresIn * 1000;
  while (Date.now() < deadline) {
    await wait(interval);
    try {
      const t = await client.post<TokenResponse>('/oauth/token', { deviceCode: start.deviceCode }, { anonymous: true });
      const creds: Credentials = {
        apiUrl: o.apiUrl,
        token: t.token,
        workspaceId: t.workspaceId,
        scopes: t.scopes,
        keyId: t.keyId,
        savedAt: new Date().toISOString(),
      };
      writeCredentials(creds, o.env);
      return creds;
    } catch (e) {
      // The server reports the device-flow state as `error.details.error`.
      const code = ((e as CliError).details as { details?: { error?: string } } | undefined)?.details?.error;
      if (code === 'authorization_pending') continue;
      if (code === 'slow_down') {
        interval += 5000;
        continue;
      }
      if (code === 'access_denied') throw new CliError('FORBIDDEN', 'Login was cancelled in the browser.');
      if (code === 'expired_token') throw new CliError('GENERIC', 'The code expired. Run `zliptal login` again.');
      throw e;
    }
  }
  throw new CliError('GENERIC', 'Timed out waiting for approval. Run `zliptal login` again.');
}

/** Best effort. If it fails the user still has the link printed above. */
export function openUrl(url: string): void {
  if (!/^https?:\/\//.test(url)) return;
  try {
    const [cmd, args]: [string, string[]] =
      process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    /* ignore */
  }
}
