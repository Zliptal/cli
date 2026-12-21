/** Stable exit codes so scripts and agents can react without parsing text. */
export const EXIT = {
  OK: 0,
  GENERIC: 1,
  USAGE: 2,
  NOT_LOGGED_IN: 10,
  INSUFFICIENT_CREDITS: 11,
  SPEND_LIMIT_EXCEEDED: 12,
  PLAN_UPGRADE_REQUIRED: 13,
  RATE_LIMITED: 14,
  FORBIDDEN: 15,
  PROVIDER_ERROR: 16,
  CONFIRMATION_REQUIRED: 17,
  NETWORK: 18,
} as const;

export type CliErrorCode = keyof typeof EXIT;

export class CliError extends Error {
  constructor(
    readonly code: CliErrorCode,
    message: string,
    readonly details?: unknown,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'CliError';
  }
  get exitCode(): number {
    return EXIT[this.code];
  }
}

/** Maps a server error code (`error.code` in the API envelope) to a CLI error code. */
export function codeFromServer(serverCode: string | undefined, status: number): CliErrorCode {
  switch (serverCode) {
    case 'UNAUTHORIZED':
      return 'NOT_LOGGED_IN';
    case 'INSUFFICIENT_CREDITS':
      return 'INSUFFICIENT_CREDITS';
    case 'SPEND_LIMIT_EXCEEDED':
      return 'SPEND_LIMIT_EXCEEDED';
    case 'PLAN_UPGRADE_REQUIRED':
    case 'SUBSCRIPTION_REQUIRED':
      return 'PLAN_UPGRADE_REQUIRED';
    case 'RATE_LIMITED':
      return 'RATE_LIMITED';
    case 'FORBIDDEN':
    case 'API_KEY_NOT_ALLOWED':
      return 'FORBIDDEN';
    case 'PROVIDER_ERROR':
      return 'PROVIDER_ERROR';
    default:
      if (status === 401) return 'NOT_LOGGED_IN';
      if (status === 429) return 'RATE_LIMITED';
      return 'GENERIC';
  }
}

const HINTS: Partial<Record<CliErrorCode, string>> = {
  NOT_LOGGED_IN: 'Run `zliptal login`.',
  INSUFFICIENT_CREDITS: 'Add credits in Zliptal (Settings → Billing), then retry.',
  PLAN_UPGRADE_REQUIRED: 'Talent sourcing needs a plan with it, or the starter credits on a new login. See https://zliptal.com/pricing.',
  FORBIDDEN: 'This login lacks the needed permission. Run `zliptal login --scopes read,sourcing:use` (add outreach:send only if you mean to send email).',
  SPEND_LIMIT_EXCEEDED: 'Raise --max-credits, or the key daily limit in Zliptal → Settings → Developers.',
};

export function hintFor(code: CliErrorCode): string | undefined {
  return HINTS[code];
}
