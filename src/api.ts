import { CliError, codeFromServer, hintFor } from './errors.js';
import { VERSION } from './version.js';

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Refuse (server side, before charging) if the worst case is higher than this. */
  maxCredits?: number;
  /** Makes a retried POST safe. */
  idempotencyKey?: string;
  /** Skip the Authorization header (device login endpoints). */
  anonymous?: boolean;
  /** Return the raw body text instead of unwrapping the JSON envelope (CSV export). */
  raw?: boolean;
  signal?: AbortSignal;
}

export interface ApiClientOptions {
  baseUrl: string;
  token?: string | null;
  fetch?: typeof fetch;
}

const RETRY_STATUS = new Set([502, 503, 504]);

export class ApiClient {
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly opts: ApiClientOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
  }

  get baseUrl(): string {
    return this.opts.baseUrl;
  }

  async request<T = unknown>(method: string, path: string, o: RequestOptions = {}): Promise<T> {
    const url = new URL(`${this.opts.baseUrl}/api/v1${path}`);
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));

    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': `zliptal-cli/${VERSION}`,
    };
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (!o.anonymous) {
      if (!this.opts.token) throw new CliError('NOT_LOGGED_IN', 'You are not logged in.', undefined, hintFor('NOT_LOGGED_IN'));
      headers.authorization = `Bearer ${this.opts.token}`;
    }
    if (o.maxCredits !== undefined) headers['x-max-credits'] = String(o.maxCredits);
    if (o.idempotencyKey) headers['idempotency-key'] = o.idempotencyKey;

    // GETs and idempotent POSTs may be retried on a gateway error; anything else never is.
    const retryable = method === 'GET' || Boolean(o.idempotencyKey);
    let attempt = 0;
    for (;;) {
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
          signal: o.signal,
        });
      } catch (e) {
        if (retryable && attempt < 2) {
          await sleep(400 * 2 ** attempt++);
          continue;
        }
        throw new CliError('NETWORK', `Could not reach ${this.opts.baseUrl}: ${(e as Error).message}`);
      }
      if (retryable && RETRY_STATUS.has(res.status) && attempt < 2) {
        await sleep(400 * 2 ** attempt++);
        continue;
      }
      if (o.raw && res.ok) return (await res.text()) as T;
      return await unwrap<T>(res);
    }
  }

  get = <T = unknown>(path: string, o?: RequestOptions) => this.request<T>('GET', path, o);
  post = <T = unknown>(path: string, body?: unknown, o?: RequestOptions) => this.request<T>('POST', path, { ...o, body });
  patch = <T = unknown>(path: string, body?: unknown, o?: RequestOptions) => this.request<T>('PATCH', path, { ...o, body });
  del = <T = unknown>(path: string, o?: RequestOptions) => this.request<T>('DELETE', path, o);
}

async function unwrap<T>(res: Response): Promise<T> {
  let json: any;
  try {
    json = await res.json();
  } catch {
    throw new CliError('GENERIC', `Unexpected response from the server (HTTP ${res.status}).`);
  }
  if (res.ok && json?.success !== false) return json.data as T;
  const err = json?.error ?? {};
  const code = codeFromServer(err.code, res.status);
  const retryAfter = res.headers.get('retry-after');
  const message = String(err.message ?? `Request failed (HTTP ${res.status})`);
  throw new CliError(
    code,
    message,
    { serverCode: err.code, status: res.status, ...(err.details ? { details: err.details } : {}), ...(retryAfter ? { retryAfter } : {}) },
    hintFor(code),
  );
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
