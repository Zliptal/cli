import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

/**
 * A small fake of the Zliptal API for tests, demos and CI. It follows the same envelope, error codes and
 * spend rules, and returns clearly synthetic people, so nothing here touches real data or real credits.
 */

export interface MockOptions {
  port?: number;
  /** Starting credits. */
  credits?: number;
  /** How long the device login stays "pending" before it approves itself. */
  autoApproveMs?: number;
  /** Scopes granted when the login approves itself. */
  scopes?: string[];
}

const PER_PROFILE = 1.5;
const ENRICH = 9;

interface Contact {
  id: string;
  workspaceId: string;
  fullName: string;
  title: string;
  company: string;
  location: string;
  skills: string[];
  yearsExperience: number;
  linkedinUrl: string;
  githubUrl: string | null;
  hasEmail: boolean;
  workEmail: string | null;
  personalEmail: string | null;
  matchScore: number;
  matchReasons: string[];
  enrichmentAttempted: boolean;
}

export interface MockServer {
  url: string;
  close: () => Promise<void>;
  /** For tests to look at what the server saw. */
  state: { credits: number; searches: any[]; requests: { method: string; path: string; headers: http.IncomingHttpHeaders }[]; campaigns: any[]; sent: string[] };
}

const FIRST = ['Alex', 'Sam', 'Jordan', 'Riley', 'Taylor', 'Casey', 'Morgan', 'Jamie', 'Robin', 'Avery'];
const LAST = ['Example', 'Sample', 'Testcase', 'Fixture', 'Placeholder'];
const COMPANIES = ['Acme Labs', 'Northwind', 'Globex', 'Initech', 'Umbrella Works'];

export async function startMockServer(opts: MockOptions = {}): Promise<MockServer> {
  const scopes = opts.scopes ?? ['read', 'sourcing:use'];
  const state: MockServer['state'] = { credits: opts.credits ?? 38, searches: [], requests: [], campaigns: [], sent: [] };
  const contacts = new Map<string, Contact>();
  const lists = new Map<string, { id: string; name: string; contactIds: string[] }>();
  const idem = new Map<string, any>();
  const devices = new Map<string, { userCode: string; at: number; polls: number; consumed: boolean; lastPoll: number }>();
  let token: string | null = null;
  let seq = 0;
  const oid = (p: string) => (p + String(++seq).padStart(6, '0') + 'a'.repeat(24)).slice(0, 24);

  const ok = (res: http.ServerResponse, data: unknown, status = 200) => send(res, status, { success: true, data });
  const fail = (res: http.ServerResponse, status: number, code: string, message: string, details?: unknown) =>
    send(res, status, { success: false, error: { code, message, ...(details ? { details } : {}) } });
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const make = (searchId: string, n: number, prompt: string): Contact => {
    const i = ++seq;
    const c: Contact = {
      id: oid('c'),
      workspaceId: 'w'.repeat(24),
      fullName: `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}${i}`,
      title: /rust/i.test(prompt) ? 'Senior Rust Engineer' : 'Senior Software Engineer',
      company: COMPANIES[i % COMPANIES.length]!,
      location: /berlin/i.test(prompt) ? 'Berlin, Germany' : 'Bangalore, India',
      skills: ['Rust', 'Distributed systems', 'PostgreSQL'].slice(0, 2 + (i % 2)),
      yearsExperience: 4 + (i % 7),
      linkedinUrl: `https://example.invalid/in/sample-${i}`,
      githubUrl: i % 2 ? `https://example.invalid/gh/sample-${i}` : null,
      hasEmail: i % 3 !== 0,
      workEmail: null,
      personalEmail: null,
      matchScore: Math.max(40, 96 - n * 2),
      matchReasons: ['Matches 2/3 skills', 'Title is a close match'],
      enrichmentAttempted: false,
    };
    contacts.set(c.id, c);
    return c;
  };

  const maxCreditsHeader = (req: http.IncomingMessage) => (req.headers['x-max-credits'] ? Number(req.headers['x-max-credits']) : null);
  const worst = (size: number) => Math.ceil(size * PER_PROFILE);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    state.requests.push({ method: req.method ?? 'GET', path, headers: req.headers });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: any = {};
    try {
      body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    } catch {
      return fail(res, 400, 'BAD_REQUEST', 'Invalid JSON');
    }
    const m = req.method ?? 'GET';

    // ---- device login (public) ----
    if (m === 'POST' && path === '/oauth/device/code') {
      const deviceCode = randomBytes(32).toString('base64url');
      const userCode = 'MOCK-' + String(1000 + devices.size);
      devices.set(createHash('sha256').update(deviceCode).digest('hex'), { userCode, at: Date.now(), polls: 0, consumed: false, lastPoll: 0 });
      const origin = `http://${req.headers.host}`;
      return ok(res, { deviceCode, userCode, verificationUri: `${origin}/app/connect`, verificationUriComplete: `${origin}/app/connect?code=${userCode}`, expiresIn: 600, interval: 1 }, 201);
    }
    if (m === 'POST' && path === '/oauth/token') {
      const d = devices.get(createHash('sha256').update(String(body.deviceCode ?? '')).digest('hex'));
      if (!d || d.consumed) return fail(res, 400, 'BAD_REQUEST', 'Invalid device code', { error: 'invalid_grant' });
      if (Date.now() - d.at < (opts.autoApproveMs ?? 50)) return fail(res, 400, 'BAD_REQUEST', 'Waiting for approval', { error: 'authorization_pending' });
      d.consumed = true;
      token = 'zlp_live_' + randomBytes(32).toString('base64url').slice(0, 43);
      return ok(res, { token, tokenType: 'Bearer', scopes, workspaceId: 'w'.repeat(24), keyId: 'k'.repeat(24) });
    }

    // ---- everything else needs the key ----
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    if (!bearer || (token && bearer !== token && !bearer.startsWith('zlp_live_'))) return fail(res, 401, 'UNAUTHORIZED', 'Not authenticated');
    token ??= bearer;
    const need = (scope: string) => {
      if (!scopes.includes(scope)) {
        fail(res, 403, 'API_KEY_NOT_ALLOWED', `This API key does not have the "${scope}" permission`, { requiredScope: scope });
        return false;
      }
      return true;
    };

    if (m === 'GET' && path === '/usage') {
      if (!need('read')) return;
      return ok(res, { credits: { total: state.credits, allowanceRemaining: 0, purchased: state.credits, periodResetAt: null }, plan: 'FREE', key: { id: 'k'.repeat(24), name: 'Mock CLI', scopes, dailyCreditLimit: null, spentToday: 0 }, recent: [] });
    }
    if (m === 'POST' && path === '/sourcing/estimate') {
      if (!need('read')) return;
      const size = body.size ?? 25;
      const eligible = state.credits >= PER_PROFILE;
      return ok(res, { pageSize: size, maxCredits: worst(size), creditsPerNewProfile: PER_PROFILE, enrichCredits: ENRICH, balance: { total: state.credits, allowanceRemaining: 0, purchased: state.credits }, eligible, reason: eligible ? null : 'No credits left', usingStarterGrant: true });
    }
    if (m === 'POST' && path === '/sourcing/parse') {
      if (!need('sourcing:use')) return;
      const p: string = String(body.prompt ?? '');
      return ok(res, { criteria: { titles: [/rust/i.test(p) ? 'Rust Engineer' : 'Software Engineer'], seniority: /senior/i.test(p) ? ['senior'] : [], skills: /rust/i.test(p) ? ['Rust'] : [], locations: /berlin/i.test(p) ? ['Berlin'] : [], countries: [], companies: [], excludeCompanies: [], industries: [], keywords: [] } });
    }

    const spend = (size: number): boolean => {
      const cap = maxCreditsHeader(req);
      if (cap !== null && worst(size) > cap) {
        fail(res, 403, 'SPEND_LIMIT_EXCEEDED', `This call could cost up to ${worst(size)} credits, above your limit of ${cap}`, { worstCase: worst(size), limit: cap });
        return false;
      }
      if (state.credits < PER_PROFILE) {
        fail(res, 402, 'INSUFFICIENT_CREDITS', 'Not enough credits', { needed: worst(size), available: state.credits });
        return false;
      }
      return true;
    };

    if (m === 'POST' && path === '/sourcing/search') {
      if (!need('sourcing:use')) return;
      const key = String(req.headers['idempotency-key'] ?? '');
      if (key && idem.has(key)) return ok(res, { ...idem.get(key), creditsCharged: 0 });
      const size = body.size ?? 25;
      if (!spend(size)) return;
      const n = Math.min(size, 10);
      const charged = Math.min(state.credits, n * PER_PROFILE);
      state.credits -= charged;
      const search = { id: oid('s'), workspaceId: 'w'.repeat(24), prompt: body.prompt, criteria: body.criteria ?? {}, status: 'COMPLETED', total: 240, fetched: n, creditsUsed: charged, canLoadMore: true, createdAt: new Date().toISOString() };
      const found = Array.from({ length: n }, (_, i) => make(search.id, i, body.prompt));
      const result = { search, contacts: found, creditsCharged: charged };
      state.searches.push({ ...search, contactIds: found.map((c) => c.id) });
      if (key) idem.set(key, result);
      return ok(res, result);
    }
    let r: RegExpExecArray | null;
    if (m === 'POST' && (r = /^\/sourcing\/searches\/([^/]+)\/more$/.exec(path))) {
      if (!need('sourcing:use')) return;
      const s = state.searches.find((x) => x.id === r![1]);
      if (!s) return fail(res, 404, 'NOT_FOUND', 'Search not found');
      const size = body.size ?? 25;
      if (!spend(size)) return;
      const n = Math.min(size, 10);
      const charged = Math.min(state.credits, n * PER_PROFILE);
      state.credits -= charged;
      const found = Array.from({ length: n }, (_, i) => make(s.id, s.fetched + i, s.prompt));
      s.fetched += n;
      s.creditsUsed += charged;
      s.contactIds.push(...found.map((c) => c.id));
      return ok(res, { search: s, contacts: found, creditsCharged: charged });
    }
    if (m === 'GET' && path === '/sourcing/searches') {
      if (!need('read')) return;
      return ok(res, state.searches);
    }
    if (m === 'GET' && (r = /^\/sourcing\/searches\/([^/]+)$/.exec(path))) {
      if (!need('read')) return;
      const s = state.searches.find((x) => x.id === r![1]);
      if (!s) return fail(res, 404, 'NOT_FOUND', 'Search not found');
      return ok(res, { search: s, contacts: s.contactIds.map((id: string) => contacts.get(id)) });
    }
    if (m === 'GET' && (r = /^\/sourcing\/contacts\/([^/]+)$/.exec(path))) {
      if (!need('read')) return;
      const c = contacts.get(r[1]!);
      return c ? ok(res, c) : fail(res, 404, 'NOT_FOUND', 'Contact not found');
    }
    if (m === 'POST' && (r = /^\/sourcing\/contacts\/([^/]+)\/enrich$/.exec(path))) {
      if (!need('sourcing:use')) return;
      const c = contacts.get(r[1]!);
      if (!c) return fail(res, 404, 'NOT_FOUND', 'Contact not found');
      const cap = maxCreditsHeader(req);
      if (cap !== null && ENRICH > cap) return fail(res, 403, 'SPEND_LIMIT_EXCEEDED', `Enrichment costs ${ENRICH} credits, above your limit of ${cap}`);
      if (!c.enrichmentAttempted) {
        if (state.credits < ENRICH) return fail(res, 402, 'INSUFFICIENT_CREDITS', 'Not enough credits');
        state.credits -= ENRICH;
        c.enrichmentAttempted = true;
        c.workEmail = `sample-${c.id.slice(-4)}@example.invalid`;
        c.hasEmail = true;
      }
      return ok(res, c);
    }
    if (path === '/sourcing/lists') {
      if (m === 'GET') return need('read') ? ok(res, [...lists.values()].map((l) => ({ id: l.id, name: l.name, contactCount: l.contactIds.length }))) : undefined;
      if (m === 'POST') {
        if (!need('sourcing:use')) return;
        const l = { id: oid('l'), name: String(body.name), contactIds: [...(body.contactIds ?? [])] as string[] };
        lists.set(l.id, l);
        return ok(res, { id: l.id, name: l.name, contactCount: l.contactIds.length }, 201);
      }
    }
    if (m === 'POST' && (r = /^\/sourcing\/lists\/([^/]+)\/contacts$/.exec(path))) {
      if (!need('sourcing:use')) return;
      const l = lists.get(r[1]!);
      if (!l) return fail(res, 404, 'NOT_FOUND', 'List not found');
      l.contactIds = [...new Set([...l.contactIds, ...(body.contactIds ?? [])])];
      return ok(res, { id: l.id, name: l.name, contactCount: l.contactIds.length });
    }
    if (m === 'POST' && path === '/sourcing/contacts/export') {
      if (!need('sourcing:use')) return;
      const rows = (body.contactIds ?? []).map((id: string) => contacts.get(id)).filter(Boolean) as Contact[];
      res.writeHead(200, { 'content-type': 'text/csv' });
      return void res.end(['name,title,company,location,email', ...rows.map((c) => `${c.fullName},${c.title},${c.company},"${c.location}",${c.workEmail ?? ''}`)].join('\n'));
    }
    if (m === 'POST' && path === '/sourcing/campaigns/draft') {
      if (!need('outreach:send')) return;
      return ok(res, { subject: `${body.role} at Example Co`, body: 'Hi {{firstName}},\n\nI came across your work at {{company}}...' });
    }
    if (m === 'POST' && path === '/sourcing/campaigns') {
      if (!need('outreach:send')) return;
      const l = lists.get(String(body.listId));
      if (!l) return fail(res, 404, 'NOT_FOUND', 'List not found');
      const c = { id: oid('m'), ...body, listName: l.name, status: 'DRAFT', stats: { recipients: l.contactIds.length } };
      state.campaigns.push(c);
      return ok(res, c, 201);
    }
    if (m === 'GET' && (r = /^\/sourcing\/campaigns\/([^/]+)$/.exec(path))) {
      if (!need('read')) return;
      const c = state.campaigns.find((x) => x.id === r![1]);
      return c ? ok(res, c) : fail(res, 404, 'NOT_FOUND', 'Campaign not found');
    }
    if (m === 'POST' && (r = /^\/sourcing\/campaigns\/([^/]+)\/(test|send)$/.exec(path))) {
      if (!need('outreach:send')) return;
      const c = state.campaigns.find((x) => x.id === r![1]);
      if (!c) return fail(res, 404, 'NOT_FOUND', 'Campaign not found');
      state.sent.push(`${r[2]}:${c.id}`);
      return ok(res, { ok: true });
    }
    if (m === 'POST' && (r = /^\/sourcing\/contacts\/([^/]+)\/convert$/.exec(path))) {
      if (!need('pipeline:write')) return;
      return ok(res, { applicationId: oid('a') });
    }
    if (m === 'GET' && path === '/jobs') {
      if (!need('read')) return;
      return ok(res, []);
    }
    return fail(res, 404, 'NOT_FOUND', `No mock for ${m} ${path}`);
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
