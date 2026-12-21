import fs from 'node:fs';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ApiClient } from './api.js';
import { clearCredentials, credentialsPath, DEFAULT_API_URL, resolveAuth } from './config.js';
import { CliError, EXIT, hintFor } from './errors.js';
import { formatContacts, formatCriteria, formatEstimate, formatSearch, formatTable } from './format.js';
import { login } from './login.js';
import { startMcpServer } from './mcp.js';
import { DEFAULT_MAX_CREDITS, summarizeContact, UNTRUSTED_NOTICE, Zliptal, type Criteria } from './ops.js';
import { VERSION } from './version.js';

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  /** Ask a yes/no question. Returns null when there is no terminal to ask on. */
  confirm: (question: string) => Promise<boolean | null>;
  readStdin: () => Promise<string>;
  env: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function realIo(): Io {
  return {
    out: (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n'),
    err: (s) => process.stderr.write(s.endsWith('\n') ? s : s + '\n'),
    env: process.env,
    confirm: async (q) => {
      if (!process.stdin.isTTY || !process.stderr.isTTY) return null;
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      try {
        const a = (await rl.question(`${q} [y/N] `)).trim().toLowerCase();
        return a === 'y' || a === 'yes';
      } finally {
        rl.close();
      }
    },
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      return Buffer.concat(chunks).toString('utf8');
    },
  };
}

const HELP = `zliptal ${VERSION} — talent sourcing from your terminal and AI tools

Usage: zliptal <command> [options]

Account
  login [--scopes read,sourcing:use] [--no-browser]   Sign in through your browser (no key to copy)
  logout                                              Forget the saved login on this machine
  whoami                                              Show who and where you are signed in as
  usage                                               Credits left and recent spend (free)

Sourcing  (spends credits; always shows the cost first)
  sourcing parse "<who you want>"                     Turn a description into filters (free)
  sourcing estimate [--size 25]                       Cost of the next page and your balance (free)
  sourcing search "<who you want>" [--size 25] [--criteria file|-] [--yes] [--max-credits N]
  sourcing more <searchId> [--size N] [--yes]         Next page of a search
  sourcing show <searchId>                            Re-open a past search (free)
  sourcing searches                                   Past searches (free)
  sourcing contact <contactId>                        One profile (free)
  sourcing enrich <contactId> [--yes] [--max-credits N]   Fill in more of a profile (higher cost)

Lists and export
  lists                                               Your talent lists
  lists create "<name>" [id...]                       Create a list, optionally with people
  lists add <listId> <id...>                          Add people to a list
  export <id...> [--out file.csv]                     CSV including emails (sensitive)
  convert <contactId> --job <jobId>                   Add a sourced person to a job's pipeline

Outreach  (needs the outreach:send permission)
  outreach draft --role "<role>" [--tone t] [--brief "…"]      AI draft (nothing sent)
  outreach create --list <id> --name n --subject s --body b|--body-file f
  outreach test <campaignId> --to you@example.com               One test email to yourself
  outreach send <campaignId> --confirm [--at ISO]               Sends to the whole list

Agents
  mcp                                                 Run as an MCP server over stdio
  setup <claude-code|codex|cursor|windsurf|vscode>    Print the config to connect an AI tool

Global options
  --json        Machine-readable output and errors
  --api-url U   Use another server (default ${DEFAULT_API_URL})
  -h, --help    Show help      -v, --version   Show version

Spending: every spend is capped at ${DEFAULT_MAX_CREDITS} credits per call unless you pass --max-credits. In scripts and agents
(no terminal) spending commands need --yes or an explicit --max-credits. ZLIPTAL_API_KEY overrides the saved login.
Exit codes: 10 not logged in, 11 no credits, 12 spend limit, 13 plan needed, 14 rate limited, 15 not permitted,
16 provider error, 17 confirmation required, 18 network.
`;

const GLOBAL = {
  json: { type: 'boolean' },
  'api-url': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

export async function run(argv: string[], io: Io = realIo()): Promise<number> {
  let json = argv.includes('--json');
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: false,
      options: {
        ...GLOBAL,
        scopes: { type: 'string' },
        'no-browser': { type: 'boolean' },
        size: { type: 'string' },
        criteria: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        'max-credits': { type: 'string' },
        'idempotency-key': { type: 'string' },
        out: { type: 'string' },
        job: { type: 'string' },
        role: { type: 'string' },
        tone: { type: 'string' },
        brief: { type: 'string' },
        list: { type: 'string' },
        name: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        'body-file': { type: 'string' },
        'from-name': { type: 'string' },
        'reply-to': { type: 'string' },
        to: { type: 'string' },
        at: { type: 'string' },
        confirm: { type: 'boolean' },
        write: { type: 'boolean' },
        port: { type: 'string' },
      },
    });
    json = Boolean(values.json);
    const [cmd, sub, ...rest] = positionals;

    if (values.version) return emit(io, json, VERSION, VERSION);
    if (!cmd || values.help || cmd === 'help') {
      io.out(HELP);
      return EXIT.OK;
    }

    const apiUrlFlag = values['api-url'] as string | undefined;
    const auth = resolveAuth(io.env);
    const baseUrl = (apiUrlFlag ?? auth.apiUrl).replace(/\/+$/, '');
    const client = () => new ApiClient({ baseUrl, token: auth.token, fetch: io.fetch });
    const z = () => new Zliptal(client());
    const num = (v: unknown, name: string): number | undefined => {
      if (v === undefined || v === true) return undefined;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) throw new CliError('USAGE', `--${name} must be a whole number of 1 or more.`);
      return n;
    };

    /** The estimate-before-spend rule. Returns the ceiling to send with the request. */
    const gateSpend = async (what: string, worst: () => Promise<number>): Promise<number> => {
      const explicit = num(values['max-credits'], 'max-credits');
      const ceiling = explicit ?? DEFAULT_MAX_CREDITS;
      if (values.yes || explicit) return ceiling;
      const cost = await worst();
      const ok = await io.confirm(`${what} will cost up to ${cost} credits. Continue?`);
      if (ok === null) {
        throw new CliError(
          'CONFIRMATION_REQUIRED',
          `${what} would cost up to ${cost} credits. Pass --yes to proceed, or --max-credits N to cap it.`,
          { worstCaseCredits: cost },
        );
      }
      if (!ok) throw new CliError('CONFIRMATION_REQUIRED', 'Cancelled. Nothing was spent.');
      return ceiling;
    };

    switch (cmd) {
      case 'login': {
        const scopes = typeof values.scopes === 'string' ? values.scopes.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
        const creds = await login({
          apiUrl: baseUrl,
          scopes,
          openBrowser: !values['no-browser'],
          say: (l) => io.err(l),
          fetch: io.fetch,
          sleep: io.sleep,
          env: io.env,
        });
        return emit(io, json, { loggedIn: true, workspaceId: creds.workspaceId, scopes: creds.scopes, apiUrl: creds.apiUrl }, `Logged in. Permissions: ${creds.scopes.join(', ')}.\nTry: zliptal sourcing search "senior Rust engineer in Berlin"`);
      }
      case 'logout': {
        const removed = clearCredentials(io.env);
        return emit(io, json, { loggedOut: removed }, removed ? 'Logged out on this machine. (Revoke the key itself in Zliptal → Settings → Developers.)' : 'Not logged in.');
      }
      case 'whoami': {
        if (!auth.token) throw new CliError('NOT_LOGGED_IN', 'You are not logged in.', undefined, hintFor('NOT_LOGGED_IN'));
        const u = await z().usage();
        const data = { apiUrl: baseUrl, source: auth.source, credentialsFile: auth.source === 'file' ? credentialsPath(io.env) : null, plan: u.plan, key: u.key, credits: u.credits };
        return emit(io, json, data, [`Server:   ${baseUrl}`, `Key:      ${u.key?.name ?? 'session'} (${(u.key?.scopes ?? []).join(', ')})`, `Plan:     ${u.plan}`, `Credits:  ${u.credits.total}`, auth.source === 'env' ? 'Using ZLIPTAL_API_KEY from the environment.' : `Saved in ${credentialsPath(io.env)}`].join('\n'));
      }
      case 'usage': {
        const u = await z().usage();
        const recent = (u.recent ?? []).slice(0, 10).map((r: any) => `  ${r.at}  ${String(r.credits).padStart(6)}  ${r.feature ?? r.reason}`).join('\n');
        return emit(io, json, u, `Plan ${u.plan}. Credits left: ${u.credits.total}${u.key?.dailyCreditLimit ? `. Spent today by this key: ${u.key.spentToday}/${u.key.dailyCreditLimit}` : ''}.${recent ? `\nRecent:\n${recent}` : ''}`);
      }

      case 'sourcing': {
        const api = z();
        switch (sub) {
          case 'parse': {
            const prompt = rest.join(' ').trim();
            if (!prompt) throw new CliError('USAGE', 'Usage: zliptal sourcing parse "<who you want>"');
            const r = await api.parse(prompt);
            return emit(io, json, r, formatCriteria(r.criteria as unknown as Record<string, unknown>));
          }
          case 'estimate': {
            const e = await api.estimate(num(values.size, 'size'));
            return emit(io, json, e, formatEstimate(e));
          }
          case 'search': {
            const prompt = rest.join(' ').trim();
            if (!prompt) throw new CliError('USAGE', 'Usage: zliptal sourcing search "<who you want>"');
            let criteria: Criteria | undefined;
            if (values.criteria) {
              const text = values.criteria === '-' ? await io.readStdin() : fs.readFileSync(String(values.criteria), 'utf8');
              try {
                criteria = JSON.parse(text);
              } catch {
                throw new CliError('USAGE', 'The criteria file is not valid JSON.');
              }
            }
            const size = num(values.size, 'size');
            const maxCredits = await gateSpend('This search', async () => (await api.estimate(size)).maxCredits);
            const r = await api.search({ prompt, ...(criteria ? { criteria } : {}), ...(size ? { size } : {}) }, { maxCredits, idempotencyKey: values['idempotency-key'] as string | undefined });
            return emit(io, json, { ...r, notice: UNTRUSTED_NOTICE, contacts: r.contacts.map(summarizeContact) }, formatSearch(r));
          }
          case 'more': {
            const [id] = rest;
            if (!id) throw new CliError('USAGE', 'Usage: zliptal sourcing more <searchId>');
            const size = num(values.size, 'size');
            const maxCredits = await gateSpend('Loading more', async () => (await api.estimate(size)).maxCredits);
            const r = await api.more(id, size, { maxCredits });
            return emit(io, json, { ...r, notice: UNTRUSTED_NOTICE, contacts: r.contacts.map(summarizeContact) }, formatSearch(r));
          }
          case 'show': {
            const [id] = rest;
            if (!id) throw new CliError('USAGE', 'Usage: zliptal sourcing show <searchId>');
            const r = await api.search_(id);
            return emit(io, json, { ...r, notice: UNTRUSTED_NOTICE, contacts: r.contacts.map(summarizeContact) }, formatSearch(r));
          }
          case 'searches': {
            const rows = await api.searches();
            return emit(io, json, rows, formatTable(rows, [['id', 'ID', 26], ['prompt', 'PROMPT', 50], ['fetched', 'GOT', 5], ['total', 'TOTAL', 7], ['creditsUsed', 'CREDITS', 7]]));
          }
          case 'contact': {
            const [id] = rest;
            if (!id) throw new CliError('USAGE', 'Usage: zliptal sourcing contact <contactId>');
            const c = await api.contact(id);
            return emit(io, json, { contact: c, notice: UNTRUSTED_NOTICE }, formatContacts([c]));
          }
          case 'enrich': {
            const [id] = rest;
            if (!id) throw new CliError('USAGE', 'Usage: zliptal sourcing enrich <contactId>');
            const maxCredits = await gateSpend('Enriching this profile', async () => (await api.estimate()).enrichCredits);
            const c = await api.enrich(id, { maxCredits });
            return emit(io, json, { contact: c, notice: UNTRUSTED_NOTICE }, formatContacts([c]));
          }
          default:
            throw new CliError('USAGE', 'Unknown sourcing command. See `zliptal --help`.');
        }
      }

      case 'lists': {
        const api = z();
        if (!sub) {
          const rows = await api.lists();
          return emit(io, json, rows, formatTable(rows, [['id', 'ID', 26], ['name', 'NAME', 40], ['contactCount', 'PEOPLE', 7]]));
        }
        if (sub === 'create') {
          const [name, ...ids] = rest;
          if (!name) throw new CliError('USAGE', 'Usage: zliptal lists create "<name>" [id...]');
          const l = await api.createList(name, ids);
          return emit(io, json, l, `Created list ${l.id} (${l.contactCount ?? ids.length} people).`);
        }
        if (sub === 'add') {
          const [listId, ...ids] = rest;
          if (!listId || !ids.length) throw new CliError('USAGE', 'Usage: zliptal lists add <listId> <id...>');
          const l = await api.addToList(listId, ids);
          return emit(io, json, l, `List now has ${l.contactCount ?? '?'} people.`);
        }
        throw new CliError('USAGE', 'Unknown lists command. See `zliptal --help`.');
      }

      case 'export': {
        const ids = [sub, ...rest].filter(Boolean) as string[];
        if (!ids.length) throw new CliError('USAGE', 'Usage: zliptal export <id...> [--out file.csv]');
        const csv = await z().exportCsv(ids);
        if (values.out) {
          fs.writeFileSync(String(values.out), csv, { mode: 0o600 });
          return emit(io, json, { written: values.out, people: ids.length }, `Wrote ${ids.length} people to ${values.out}. It contains email addresses: handle it as personal data.`);
        }
        io.out(csv);
        return EXIT.OK;
      }

      case 'convert': {
        if (!sub || !values.job) throw new CliError('USAGE', 'Usage: zliptal convert <contactId> --job <jobId>');
        const r = await z().convert(sub, String(values.job));
        return emit(io, json, r, 'Added to the job pipeline.');
      }

      case 'outreach': {
        const api = z();
        switch (sub) {
          case 'draft': {
            if (!values.role) throw new CliError('USAGE', 'Usage: zliptal outreach draft --role "<role>" [--tone t] [--brief "…"]');
            const d = await api.draftEmail({ role: String(values.role), tone: values.tone as string | undefined, brief: values.brief as string | undefined });
            return emit(io, json, d, `Subject: ${d.subject}\n\n${d.body}\n\n(Nothing was sent. Merge tags like {{firstName}} fill in per person.)`);
          }
          case 'create': {
            const body = values['body-file'] ? fs.readFileSync(String(values['body-file']), 'utf8') : (values.body as string | undefined);
            if (!values.list || !values.name || !values.subject || !body) throw new CliError('USAGE', 'Usage: zliptal outreach create --list <id> --name n --subject s --body b|--body-file f');
            const c = await api.createCampaign({ name: String(values.name), listId: String(values.list), subject: String(values.subject), body, fromName: values['from-name'] as string | undefined, replyToEmail: values['reply-to'] as string | undefined });
            return emit(io, json, c, `Draft campaign ${c.id} created. Nothing has been sent.\nSend yourself a test: zliptal outreach test ${c.id} --to you@example.com`);
          }
          case 'test': {
            const [id] = rest;
            if (!id || !values.to) throw new CliError('USAGE', 'Usage: zliptal outreach test <campaignId> --to you@example.com');
            const r = await api.testCampaign(id, String(values.to));
            return emit(io, json, r, `Test email sent to ${values.to}.`);
          }
          case 'send': {
            const [id] = rest;
            if (!id) throw new CliError('USAGE', 'Usage: zliptal outreach send <campaignId> --confirm');
            const c = await api.campaign(id);
            const n = c?.stats?.recipients ?? '?';
            if (!values.confirm) {
              throw new CliError('CONFIRMATION_REQUIRED', `This sends "${c?.subject ?? 'the campaign'}" to ${n} people on "${c?.listName ?? 'the list'}". Review with \`zliptal outreach test\`, then rerun with --confirm.`, { recipients: n });
            }
            const r = await api.sendCampaign(id, values.at as string | undefined);
            return emit(io, json, r, `Campaign ${id} is sending to ${n} people.`);
          }
          default:
            throw new CliError('USAGE', 'Unknown outreach command. See `zliptal --help`.');
        }
      }

      case 'mcp': {
        if (!auth.token) io.err('zliptal mcp: not logged in yet. Tools will ask the user to run `zliptal login`.');
        await startMcpServer({ client: client(), allowSend: io.env.ZLIPTAL_MCP_ALLOW_SEND === '1' });
        return -1; // keeps running until the transport closes
      }

      case 'setup':
        return emit(io, json, { agent: sub }, setupText(sub));

      case 'mock-server': {
        const { startMockServer } = await import('./mock/server.js');
        const m = await startMockServer({ port: num(values.port, 'port') ?? 8787 });
        io.err(`Mock Zliptal API on ${m.url}\nTry: ZLIPTAL_API_URL=${m.url} zliptal login --no-browser`);
        return -1;
      }

      default:
        throw new CliError('USAGE', `Unknown command "${cmd}". See \`zliptal --help\`.`);
    }
  } catch (e) {
    return fail(io, json, e);
  }
}

function emit(io: Io, json: boolean, data: unknown, human: string): number {
  io.out(json ? JSON.stringify({ ok: true, data }) : human);
  return EXIT.OK;
}

function fail(io: Io, json: boolean, e: unknown): number {
  const err = e instanceof CliError ? e : new CliError('GENERIC', (e as Error)?.message ?? String(e));
  if (json) {
    io.out(JSON.stringify({ ok: false, error: { code: err.code, message: err.message, details: err.details, hint: err.hint } }));
  } else {
    io.err(`Error: ${err.message}`);
    if (err.hint) io.err(err.hint);
  }
  return err.exitCode;
}

export function setupText(agent: string | undefined): string {
  const server = `npx -y @zliptal/cli mcp`;
  const json = `{\n  "mcpServers": {\n    "zliptal": { "command": "npx", "args": ["-y", "@zliptal/cli", "mcp"] }\n  }\n}`;
  const first = `First sign in once:  npx -y @zliptal/cli login`;
  switch (agent) {
    case 'claude-code':
      return `${first}\nThen add the server:\n  claude mcp add zliptal -- ${server}\nAnd the skill:\n  /plugin marketplace add zliptal/talent-sourcing-skill`;
    case 'codex':
      return `${first}\nAdd to ~/.codex/config.toml:\n\n[mcp_servers.zliptal]\ncommand = "npx"\nargs = ["-y", "@zliptal/cli", "mcp"]`;
    case 'cursor':
      return `${first}\nAdd to ~/.cursor/mcp.json (or .cursor/mcp.json in a project):\n\n${json}`;
    case 'windsurf':
      return `${first}\nAdd to ~/.codeium/windsurf/mcp_config.json:\n\n${json}`;
    case 'vscode':
      return `${first}\nAdd to .vscode/mcp.json:\n\n{\n  "servers": {\n    "zliptal": { "type": "stdio", "command": "npx", "args": ["-y", "@zliptal/cli", "mcp"] }\n  }\n}`;
    default:
      return `Usage: zliptal setup <claude-code|codex|cursor|windsurf|vscode>\n\nAny MCP client: command "npx", args ["-y", "@zliptal/cli", "mcp"].`;
  }
}
