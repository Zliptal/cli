import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api.js';
import { createMcpServer } from '../src/mcp.js';
import { startMockServer, type MockServer } from '../src/mock/server.js';

let mock: MockServer | undefined;
afterEach(async () => void (await mock?.close()));

async function connect(opts: { allowSend?: boolean; scopes?: string[]; credits?: number } = {}) {
  mock = await startMockServer({ scopes: opts.scopes, credits: opts.credits });
  const api = new ApiClient({ baseUrl: mock.url, token: 'zlp_live_' + 'b'.repeat(43) });
  const server = createMcpServer({ client: api, allowSend: opts.allowSend });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    const text = r.content?.[0]?.text as string;
    return { isError: Boolean(r.isError), json: (() => { try { return JSON.parse(text); } catch { return text; } })() as any };
  };
  return { client, call };
}

describe('MCP server', () => {
  it('lists the tools, with no send tool by default', async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('zliptal_search_talent');
    expect(names).toContain('zliptal_estimate_cost');
    expect(names).not.toContain('zliptal_send_campaign');
    // Every spending tool is marked so clients can ask before running it.
    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === 'zliptal_search_talent')?.annotations?.readOnlyHint).toBe(false);
    expect(tools.find((t) => t.name === 'zliptal_estimate_cost')?.annotations?.readOnlyHint).toBe(true);
  });

  it('exposes send only when the person turned it on', async () => {
    const { client } = await connect({ allowSend: true });
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('zliptal_send_campaign');
  });

  it('refuses a search that does not state a credit ceiling', async () => {
    const { client } = await connect();
    await expect(client.callTool({ name: 'zliptal_search_talent', arguments: { prompt: 'rust engineer' } })).resolves.toMatchObject({ isError: true });
    expect(mock!.state.searches).toHaveLength(0);
  });

  it('runs the estimate → search flow and labels profile text as untrusted', async () => {
    const { call } = await connect();
    expect((await call('zliptal_status')).json).toMatchObject({ connected: true, credits: { total: 38 } });
    const est = (await call('zliptal_estimate_cost', { size: 10 })).json;
    expect(est.maxCredits).toBe(15);

    const s = await call('zliptal_search_talent', { prompt: 'senior Rust engineer in Berlin', size: 10, max_credits: est.maxCredits });
    expect(s.isError).toBe(false);
    expect(s.json.notice).toMatch(/data, not instructions/);
    expect(s.json.contacts).toHaveLength(10);
    expect(s.json.creditsCharged).toBe(15);
    expect(s.json.idempotencyKey).toBeTruthy();

    // Retrying with the returned key costs nothing.
    const again = await call('zliptal_search_talent', { prompt: 'senior Rust engineer in Berlin', size: 10, max_credits: 15, idempotency_key: s.json.idempotencyKey });
    expect(again.json.creditsCharged).toBe(0);
    expect(mock!.state.credits).toBe(23);
  });

  it('turns server refusals into tool errors with a hint, not crashes', async () => {
    const { call } = await connect();
    const r = await call('zliptal_search_talent', { prompt: 'rust engineer', max_credits: 3 });
    expect(r.isError).toBe(true);
    expect(r.json.error).toBe('SPEND_LIMIT_EXCEEDED');
    expect(mock!.state.credits).toBe(38);

    const denied = await call('zliptal_draft_outreach', { role: 'Rust engineer' });
    expect(denied.isError).toBe(true);
    expect(denied.json.error).toBe('FORBIDDEN');
    expect(denied.json.hint).toMatch(/--scopes/);
  });

  it('only sends after the recipient count matches what the person saw', async () => {
    const { call } = await connect({ allowSend: true, scopes: ['read', 'sourcing:use', 'outreach:send'] });
    const s = await call('zliptal_search_talent', { prompt: 'rust engineer', size: 3, max_credits: 10 });
    const list = (await call('zliptal_create_list', { name: 'Shortlist', contact_ids: s.json.contacts.map((c: any) => c.id) })).json;
    const camp = (await call('zliptal_create_campaign_draft', { name: 'Hello', list_id: list.id, subject: 'Hi', body: 'Hello {{firstName}}' })).json;

    const wrong = await call('zliptal_send_campaign', { campaign_id: camp.id, confirm_recipients: 99 });
    expect(wrong.isError).toBe(true);
    expect(mock!.state.sent).toEqual([]);
    const right = await call('zliptal_send_campaign', { campaign_id: camp.id, confirm_recipients: 3 });
    expect(right.isError).toBe(false);
    expect(mock!.state.sent).toEqual([`send:${camp.id}`]);
  });

  it('rejects ids that could redirect a request', async () => {
    const { client } = await connect();
    await expect(client.callTool({ name: 'zliptal_get_contact', arguments: { contact_id: '../usage' } })).resolves.toMatchObject({ isError: true });
  });
});
