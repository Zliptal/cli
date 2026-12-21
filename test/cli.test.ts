import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXIT } from '../src/errors.js';
import { harness, type Harness } from './helpers.js';

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(() => h.close());

const login = (scopes?: string) => h.cli(['login', '--no-browser', ...(scopes ? ['--scopes', scopes] : [])]);

describe('login', () => {
  it('signs in through the device flow and stores the key privately', async () => {
    const r = await login();
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/Your code:\s+MOCK-/);
    expect(r.err).toContain('/app/connect?code=');

    const file = path.join(h.configDir, 'credentials.json');
    const creds = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(creds.token).toMatch(/^zlp_live_/);
    expect(creds.scopes).toEqual(['read', 'sourcing:use']);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    // The key is never printed, in either stream.
    expect(r.out + r.err).not.toContain(creds.token);
    const who = await h.cli(['whoami']);
    expect(who.code).toBe(0);
    expect(who.out + who.err).not.toContain(creds.token);
  });

  it('logs out by removing the file', async () => {
    await login();
    expect((await h.cli(['logout'])).code).toBe(0);
    expect(fs.existsSync(path.join(h.configDir, 'credentials.json'))).toBe(false);
    expect((await h.cli(['usage'])).code).toBe(EXIT.NOT_LOGGED_IN);
  });
});

describe('not logged in', () => {
  it('exits 10 with a hint, and a JSON error when asked', async () => {
    const r = await h.cli(['sourcing', 'estimate']);
    expect(r.code).toBe(EXIT.NOT_LOGGED_IN);
    expect(r.err).toContain('zliptal login');

    const j = await h.cli(['sourcing', 'estimate', '--json']);
    expect(JSON.parse(j.out)).toMatchObject({ ok: false, error: { code: 'NOT_LOGGED_IN' } });
  });

  it('accepts ZLIPTAL_API_KEY without any saved login', async () => {
    const r = await h.cli(['usage', '--json'], { env: { ZLIPTAL_API_KEY: 'zlp_live_' + 'a'.repeat(43) } });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).data.credits.total).toBe(38);
  });
});

describe('spending is gated', () => {
  beforeEach(async () => void (await login()));

  it('refuses to spend without a terminal and without --yes, and says what it would cost', async () => {
    const r = await h.cli(['sourcing', 'search', 'senior Rust engineer in Berlin', '--json']);
    expect(r.code).toBe(EXIT.CONFIRMATION_REQUIRED);
    expect(JSON.parse(r.out).error.message).toMatch(/up to 38 credits/);
    expect(h.mock.state.credits).toBe(38);
    expect(h.mock.state.searches).toHaveLength(0);
  });

  it('asks on a terminal, and a "no" spends nothing', async () => {
    const no = await h.cli(['sourcing', 'search', 'rust engineer'], { tty: true, answer: false });
    expect(no.code).toBe(EXIT.CONFIRMATION_REQUIRED);
    expect(h.mock.state.credits).toBe(38);
    const yes = await h.cli(['sourcing', 'search', 'rust engineer'], { tty: true, answer: true });
    expect(yes.code).toBe(0);
    expect(h.mock.state.credits).toBeLessThan(38);
  });

  it('searches with --yes, scores people, and labels profile text as data', async () => {
    const r = await h.cli(['sourcing', 'search', 'senior Rust engineer in Berlin', '--size', '10', '--yes', '--json']);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.out).data;
    expect(data.notice).toMatch(/data, not instructions/);
    expect(data.contacts).toHaveLength(10);
    expect(data.contacts[0]).toMatchObject({ score: expect.any(Number), why: expect.any(Array) });
    expect(data.creditsCharged).toBe(15);
    expect(h.mock.state.credits).toBe(23);
  });

  it('sends a ceiling with every spend, and the server refuses before charging when it is too low', async () => {
    const r = await h.cli(['sourcing', 'search', 'rust engineer', '--max-credits', '5', '--json']);
    expect(r.code).toBe(EXIT.SPEND_LIMIT_EXCEEDED);
    expect(JSON.parse(r.out).error.code).toBe('SPEND_LIMIT_EXCEEDED');
    expect(h.mock.state.credits).toBe(38);
    const sent = h.mock.state.requests.filter((q) => q.path === '/sourcing/search').at(-1)!;
    expect(sent.headers['x-max-credits']).toBe('5');
    expect(sent.headers['idempotency-key']).toBeTruthy();
  });

  it('does not charge twice when the same search is retried with the same idempotency key', async () => {
    const args = ['sourcing', 'search', 'rust engineer', '--yes', '--idempotency-key', 'retry-1', '--json'];
    const first = JSON.parse((await h.cli(args)).out).data;
    const afterFirst = h.mock.state.credits;
    const second = JSON.parse((await h.cli(args)).out).data;
    expect(second.search.id).toBe(first.search.id);
    expect(second.creditsCharged).toBe(0);
    expect(h.mock.state.credits).toBe(afterFirst);
  });

  it('reports running out of credits with exit 11', async () => {
    await h.close();
    h = await harness({ credits: 1 });
    await login();
    const r = await h.cli(['sourcing', 'search', 'rust engineer', '--yes']);
    expect(r.code).toBe(EXIT.INSUFFICIENT_CREDITS);
  });

  it('enrichment is gated the same way and the profile gets an email', async () => {
    const s = JSON.parse((await h.cli(['sourcing', 'search', 'rust engineer', '--size', '2', '--yes', '--json'])).out).data;
    const id = s.contacts[0].id;
    expect((await h.cli(['sourcing', 'enrich', id, '--json'])).code).toBe(EXIT.CONFIRMATION_REQUIRED);
    const before = h.mock.state.credits;
    expect((await h.cli(['sourcing', 'enrich', id, '--yes'])).code).toBe(0);
    expect(h.mock.state.credits).toBe(before - 9);
    // A second enrichment of the same person is free.
    expect((await h.cli(['sourcing', 'enrich', id, '--yes'])).code).toBe(0);
    expect(h.mock.state.credits).toBe(before - 9);
  });

  it('rejects ids that are not ids before any request', async () => {
    const r = await h.cli(['sourcing', 'show', '../../auth/me']);
    expect(r.code).toBe(EXIT.USAGE);
  });
});

describe('permissions and outreach', () => {
  it('explains a missing permission and how to get it', async () => {
    await login();
    const r = await h.cli(['outreach', 'draft', '--role', 'Rust engineer']);
    expect(r.code).toBe(EXIT.FORBIDDEN);
    expect(r.err).toContain('--scopes');
  });

  it('never sends without --confirm, even with the permission', async () => {
    await h.close();
    h = await harness({ scopes: ['read', 'sourcing:use', 'outreach:send'] });
    await login();
    const s = JSON.parse((await h.cli(['sourcing', 'search', 'rust engineer', '--size', '3', '--yes', '--json'])).out).data;
    const list = JSON.parse((await h.cli(['lists', 'create', 'Shortlist', ...s.contacts.map((c: any) => c.id), '--json'])).out).data;
    const camp = JSON.parse((await h.cli(['outreach', 'create', '--list', list.id, '--name', 'Hello', '--subject', 'Hi', '--body', 'Hello {{firstName}}', '--json'])).out).data;
    expect(h.mock.state.sent).toEqual([]);

    const refused = await h.cli(['outreach', 'send', camp.id, '--json']);
    expect(refused.code).toBe(EXIT.CONFIRMATION_REQUIRED);
    expect(h.mock.state.sent).toEqual([]);

    expect((await h.cli(['outreach', 'send', camp.id, '--confirm'])).code).toBe(0);
    expect(h.mock.state.sent).toEqual([`send:${camp.id}`]);
  });
});

describe('export', () => {
  it('writes a private file', async () => {
    await login();
    const s = JSON.parse((await h.cli(['sourcing', 'search', 'rust engineer', '--size', '2', '--yes', '--json'])).out).data;
    const out = path.join(h.configDir, 'people.csv');
    const r = await h.cli(['export', ...s.contacts.map((c: any) => c.id), '--out', out]);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toContain('name,title,company');
    if (process.platform !== 'win32') expect(fs.statSync(out).mode & 0o777).toBe(0o600);
  });
});

describe('help and setup', () => {
  it('prints help, version and per-tool setup', async () => {
    expect((await h.cli([])).out).toContain('Usage: zliptal');
    expect((await h.cli(['--version'])).out.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect((await h.cli(['setup', 'claude-code'])).out).toContain('claude mcp add zliptal');
    expect((await h.cli(['nope'])).code).toBe(EXIT.USAGE);
  });
});
