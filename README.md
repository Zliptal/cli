# Zliptal CLI (optional)

> **You may not need this.** To use Zliptal from Claude Code, Cursor and similar tools, create an API key in Zliptal → Settings → Developers and add the hosted MCP server at `https://zliptal.com/api/v1/mcp`. See the [skill's setup](https://github.com/zliptal/talent-sourcing-skill#2-connect-zliptal-to-fetch-real-profiles). This CLI is for people who want a terminal command or a local (stdio) MCP server.
>
> The package is **not published to npm yet**. Until it is, install it from source (below) and replace `npx -y @zliptal/cli` in the examples with `zliptal`.

Talent sourcing from your terminal and your AI coding tools. Describe who you want to hire, get a scored list of real profiles, shortlist them, and (only if you choose) email them, all through your own [Zliptal](https://zliptal.com) account.

It is two things in one package:

- a **command line**: `zliptal sourcing search "senior Rust engineer in Berlin"`
- an **MCP server** (stdio) so Claude Code, Codex, Cursor, Windsurf and VS Code can do the same for you

Pair it with the [talent-sourcing skill](https://github.com/zliptal/talent-sourcing-skill), which teaches your AI tool *how* to run a good search.

## Install and sign in

```bash
git clone https://github.com/zliptal/cli && cd cli
npm ci && npm run build && npm link      # puts `zliptal` on your PATH
zliptal login
```

Your browser opens, you check the code, pick a workspace and the permissions to grant, and approve. There is no key to copy. The CLI stores its own key in `~/.config/zliptal/credentials.json` (mode `0600`). New accounts may receive a small number of starter credits on first login so you can try a search; see [Cost](#cost).

Requires Node 20 or newer. Instead of signing in you can set `ZLIPTAL_API_KEY` to a key from Settings → Developers.

## Use it from the command line

```bash
zliptal sourcing parse "senior Rust engineer in Berlin, 5+ years"   # free: shows the filters
zliptal sourcing estimate                                          # free: what the next page costs
zliptal sourcing search "senior Rust engineer in Berlin" --max-credits 40
zliptal sourcing more <searchId>
zliptal lists create "Rust shortlist" <contactId> <contactId>
zliptal export <contactId> <contactId> --out shortlist.csv         # includes emails: personal data
```

Every command takes `--json`. `zliptal --help` lists everything.

## Use it from an AI tool (MCP)

```bash
zliptal setup claude-code     # or: codex, cursor, windsurf, vscode
```

prints the exact config. For most tools it is:

```json
{ "mcpServers": { "zliptal": { "command": "zliptal", "args": ["mcp"] } } }
```

The server uses the login you made above (or `ZLIPTAL_API_KEY`). It exposes 18 tools: status, parse, estimate, search, load more, past searches, profiles, enrich, lists, export, jobs, add to job, and outreach drafting.

## Safety, by design

| Risk | What stops it |
| --- | --- |
| Spending credits by accident | Every spend carries a ceiling (`--max-credits`, default 50) that **the server enforces before charging**. Without a terminal, spending needs `--yes` or an explicit ceiling. The MCP search tool *requires* `max_credits`. |
| Double charge on a retry | Searches carry an `Idempotency-Key`; a replay returns the first result and charges nothing. |
| Emailing real people | Sending needs the `outreach:send` permission, which is **off by default**. The CLI also needs `--confirm`. The MCP server has **no send tool** unless you set `ZLIPTAL_MCP_ALLOW_SEND=1`, and then it must be given the exact recipient count you were shown. |
| A profile that tries to give your AI instructions | Results carry a notice that profile text is data. Tool descriptions repeat it. Treat it as a defence in depth, not a guarantee: review before you act. |
| Leaked key | Keys are pinned to one workspace, scoped, can have a daily credit limit and an expiry, and are revoked in Zliptal → Settings → Developers. Only a hash is stored on the server. Keys cannot reach billing, members, or settings. |

## Cost

Reading, parsing, estimating, listing and exporting are free. Searching costs about 1.5 credits per **new** profile (people you already have are free), and enriching one profile about 9 credits. `zliptal sourcing estimate` shows the exact worst case before you spend. Plans and credit packs: <https://zliptal.com/pricing>.

## Configuration

| Variable | Meaning |
| --- | --- |
| `ZLIPTAL_API_KEY` | Use this key instead of the saved login (CI, containers). |
| `ZLIPTAL_API_URL` | Another server. Default `https://zliptal.com`. |
| `ZLIPTAL_CONFIG_DIR` | Where the login is stored. |
| `ZLIPTAL_MCP_ALLOW_SEND` | `1` adds the send-campaign tool to the MCP server. |

## Exit codes

`0` ok · `1` error · `2` usage · `10` not logged in · `11` out of credits · `12` spend limit · `13` plan needed · `14` rate limited · `15` not permitted · `16` provider error · `17` confirmation required · `18` network.

## Try it without an account

```bash
zliptal mock-server &
ZLIPTAL_API_URL=http://127.0.0.1:8787 zliptal login --no-browser
```

The mock follows the real API's rules and returns obviously fake people. It is also what the test suite runs against.

## Responsible use

You are responsible for how you contact people. Follow the privacy and anti-spam laws that apply to you and your candidates, honour opt-outs, and respect the terms of any site you use alongside this tool. Do not use it to discriminate on protected characteristics. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Develop

```bash
npm ci && npm test && npm run build
```

MIT licensed. © 2026 Zliptal.
