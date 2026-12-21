import type { Contact, Estimate, SearchResult } from './ops.js';
import { summarizeContact } from './ops.js';

const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n));

export function formatEstimate(e: Estimate): string {
  const lines = [
    `Next page: up to ${e.pageSize} profiles, at most ${e.maxCredits} credits (${e.creditsPerNewProfile} each; people you already have are free).`,
    `Balance: ${e.balance.total} credits${e.usingStarterGrant ? ' (starter credits)' : ''}.`,
  ];
  if (!e.eligible) lines.push(`Cannot search now: ${e.reason ?? 'not eligible'}`);
  return lines.join('\n');
}

export function formatContacts(contacts: Contact[]): string {
  if (!contacts.length) return 'No matching profiles.';
  const rows = contacts.map((c) => {
    const s = summarizeContact(c);
    return `${pad(s.id, 26)} ${pad(String(s.score), 4)} ${pad(s.name, 24)} ${pad(s.title ?? '', 30)} ${pad(s.company ?? '', 22)} ${pad(s.location ?? '', 18)}`;
  });
  return [`${pad('ID', 26)} ${pad('FIT', 4)} ${pad('NAME', 24)} ${pad('TITLE', 30)} ${pad('COMPANY', 22)} LOCATION`, ...rows].join('\n');
}

export function formatSearch(r: SearchResult): string {
  const s = r.search;
  return [
    `Search ${s.id}: ${s.fetched} of ${s.total} profiles fetched, ${s.creditsUsed} credits used in total${r.creditsCharged !== undefined ? ` (${r.creditsCharged} this call)` : ''}.`,
    '',
    formatContacts(r.contacts),
    '',
    s.canLoadMore ? `More available: zliptal sourcing more ${s.id}` : 'No more results for this search.',
  ].join('\n');
}

export function formatCriteria(c: Record<string, unknown>): string {
  return Object.entries(c)
    .filter(([, v]) => (Array.isArray(v) ? v.length : v !== undefined && v !== null))
    .map(([k, v]) => `${pad(k, 16)} ${Array.isArray(v) ? v.join(', ') : String(v)}`)
    .join('\n');
}

export function formatTable(rows: Record<string, unknown>[], columns: [key: string, label: string, width: number][]): string {
  if (!rows.length) return '(none)';
  const head = columns.map(([, l, w]) => pad(l, w)).join(' ');
  const body = rows.map((r) => columns.map(([k, , w]) => pad(String(r[k] ?? ''), w)).join(' '));
  return [head, ...body].join('\n');
}
