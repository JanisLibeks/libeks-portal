import type { McpContext, McpTool } from '../../mcp/server.js';
import { budgetApi, BudgetUnavailable, type BudgetProxyDeps } from './proxy.js';

/**
 * MCP tools for the Libeks Budget app (the money coach in a Claude chat). Registered only when the budget proxy
 * is configured. Every call goes to the budget app's coach endpoints (`/budget/api/coach/…`) over the internal
 * URL with the shared key and the calling admin's identity, exactly as the /budget proxy does.
 *
 * Money in every result is EUROS (numbers, 2 decimals; the budget app converts from its cents). Names of plan
 * lines, goals and wishes are the user's own, unchanged. Transactions carry no IBANs or bank references.
 *
 * All tools are read-only except `propose_plan_change`, which creates a PENDING proposal — the plan changes only
 * when the user accepts it in the budget app.
 */

export type BudgetMcpDeps = Pick<BudgetProxyDeps, 'url' | 'sharedKey' | 'connectTimeoutMs' | 'responseTimeoutMs'>;

export const BUDGET_INSTRUCTIONS =
  'Libeks Budget (money coach): live household budget data. Money values are euros (numbers with 2 decimals); ' +
  'negative = over plan / money out. Periods run from salary day to the day before the next one and are keyed by the ' +
  'month they start in (YYYY-MM); call budget_periods to pick one. Start with budget_status, then budget_plan_lines. ' +
  'The only write is propose_plan_change: it creates a PENDING proposal the user accepts or rejects in the budget app; ' +
  'say so when you use it and never claim the plan was changed.';

const PERIOD = { type: 'string', pattern: '^\\d{4}-\\d{2}$', description: 'Period key YYYY-MM (the month the salary period starts in). Default: the current period.' };
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

type Call = (ctx: McpContext, method: 'GET' | 'POST', path: string, opts?: { query?: Record<string, string | number | undefined>; body?: unknown }) => Promise<unknown>;

/** Budget app answer → tool result: JSON as-is; a 4xx/5xx `{ error, message }` → `{ error, message }` (isError). */
function caller(deps: BudgetMcpDeps): Call {
  return async (ctx, method, path, opts) => {
    if (!ctx.user) return { error: 'forbidden', message: 'admin only' };
    try {
      const r = await budgetApi(deps, { email: ctx.user.email, clientIp: ctx.clientIp, userAgent: ctx.userAgent }, method, path, opts);
      if (r.status >= 400) {
        const b = (r.body && typeof r.body === 'object' ? r.body : {}) as { error?: unknown; message?: unknown };
        return { error: typeof b.error === 'string' ? b.error : `http_${r.status}`, message: typeof b.message === 'string' ? b.message : `budget app answered ${r.status}` };
      }
      return r.body;
    } catch (err) {
      if (err instanceof BudgetUnavailable) return { error: err.code, message: err.message };
      throw err;
    }
  };
}

export function budgetTools(deps: BudgetMcpDeps): McpTool[] {
  const call = caller(deps);
  const noArgs = { type: 'object', properties: {}, additionalProperties: false };
  const periodOnly = { type: 'object', properties: { period: PERIOD }, additionalProperties: false };
  return [
    {
      name: 'budget_periods',
      title: 'Budget periods',
      description: 'Salary periods that have data (newest first) with start/end dates and which one is current. Use the keys as `period` in the other budget tools.',
      inputSchema: noArgs,
      run: (_a, ctx) => call(ctx, 'GET', 'coach/periods'),
    },
    {
      name: 'budget_status',
      title: 'Budget status',
      description:
        'Overview of a period: dates, days to salary, overall status (blue ahead / green on plan / yellow slightly over / red over), ' +
        'money left today / this week / this period, projected end, income planned vs actual, plan vs salary, totals per group.',
      inputSchema: periodOnly,
      run: (a, ctx) => call(ctx, 'GET', 'coach/status', { query: { period: str(a['period']) } }),
    },
    {
      name: 'budget_plan_lines',
      title: 'Plan lines',
      description:
        'Every plan line of a period: id, name, group, judge (fixed / invoice / weekly / jump / pace / pot), planned, actual, expected by now, ' +
        'projected at period end, status and flags; plus the top overruns.',
      inputSchema: periodOnly,
      run: (a, ctx) => call(ctx, 'GET', 'coach/plan-lines', { query: { period: str(a['period']) } }),
    },
    {
      name: 'budget_transactions',
      title: 'Transactions',
      description:
        'Bank transactions of a period, newest first: date, amount (negative = money out), bank text, counterparty, plan line, account nickname. ' +
        'Filter by plan line (name or id, or "unsorted") and/or a search text. No IBANs or bank references are returned.',
      inputSchema: {
        type: 'object',
        properties: {
          period: PERIOD,
          line: { type: 'string', description: 'Plan line name or id (see budget_plan_lines), or "unsorted".' },
          limit: { type: 'number', minimum: 1, maximum: 200, description: 'Max rows (default 50, max 200).' },
          search: { type: 'string', maxLength: 100, description: 'Text to look for in the bank text, counterparty or note.' },
        },
        additionalProperties: false,
      },
      run: (a, ctx) => {
        const raw = typeof a['limit'] === 'number' && Number.isFinite(a['limit']) ? Math.trunc(a['limit']) : 50;
        const limit = Math.min(200, Math.max(1, raw));
        return call(ctx, 'GET', 'coach/transactions', { query: { period: str(a['period']), line: str(a['line']), limit, search: str(a['search']) } });
      },
    },
    {
      name: 'budget_goals',
      title: 'Savings goals',
      description: 'Savings goals in priority order: target, saved, remaining, percent, deadline, status, and the app\'s forecast (period it is fully funded, monthly amount) from the average monthly surplus.',
      inputSchema: noArgs,
      run: (_a, ctx) => call(ctx, 'GET', 'coach/goals'),
    },
    {
      name: 'budget_wishlist',
      title: 'Wishlist',
      description: 'Wishes in priority order: price or price range, priority (need / want / dream), status, earliest date, and when it becomes affordable ("pieejams", availableFrom = period key) after the goals ahead of it.',
      inputSchema: noArgs,
      run: (_a, ctx) => call(ctx, 'GET', 'coach/wishlist'),
    },
    {
      name: 'budget_proposals',
      title: 'Plan proposals',
      description: 'Plan change proposals (newest first): source (coach / app), how they arrived (sheet / mcp), scope, period, changes per line (from → to, current amount), status, and the plan balance before / after.',
      inputSchema: {
        type: 'object',
        properties: { status: { type: 'string', enum: ['pending', 'accepted', 'rejected'] } },
        additionalProperties: false,
      },
      run: (a, ctx) => call(ctx, 'GET', 'coach/proposals', { query: { status: str(a['status']) } }),
    },
    {
      name: 'budget_weekly_review',
      title: 'Weekly review',
      description:
        'The app\'s Sunday weekly review(s), newest first (default: the latest only; `limit` up to 10 to see the trend). Each: ISO week, ' +
        'period, source ("ai" = written by Claude, "template" = from the facts only), headline and bullets (Latvian), per-goal verdict ' +
        '(on_track / at_risk / unrealistic / no_deadline / reached) with a note, the monthly amount needed and the deadline, the ' +
        'pending proposals it created, and its facts (overall status, left, top overruns / underruns, average monthly surplus, wish ' +
        'date changes, unsorted transactions). Empty list = no review yet.',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'number', minimum: 1, maximum: 10, description: 'How many reviews (default 1, max 10).' } },
        additionalProperties: false,
      },
      run: (a, ctx) => {
        const raw = typeof a['limit'] === 'number' && Number.isFinite(a['limit']) ? Math.trunc(a['limit']) : 1;
        return call(ctx, 'GET', 'coach/weekly-reviews', { query: { limit: Math.min(10, Math.max(1, raw)) } });
      },
    },
    {
      name: 'propose_plan_change',
      title: 'Propose a plan change',
      description:
        'Creates a PENDING plan change proposal (source "coach") in the budget app. It changes NOTHING in the plan: the user reviews it ' +
        'and accepts or rejects it in the app (Ieteikumi). Each change sets a plan line (name or id from budget_plan_lines) to a new ' +
        'amount in euros; `from` defaults to the current amount. scope: "current" = from this period on, "next" = from the next ' +
        'period on, "once" = only the given `period` (default current). Unknown line names are rejected with the list of valid ones.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: 120, description: 'Short title, in Latvian like the app.' },
          reason: { type: 'string', maxLength: 1000, description: 'Why (shown to the user in the app).' },
          scope: { type: 'string', enum: ['current', 'next', 'once'] },
          period: { ...PERIOD, description: 'Only for scope "once": the period key YYYY-MM (default: current).' },
          changes: {
            type: 'array',
            minItems: 1,
            maxItems: 30,
            items: {
              type: 'object',
              properties: {
                line: { type: 'string', description: 'Plan line name or id.' },
                to: { type: 'number', minimum: 0, description: 'New planned amount, euros.' },
                from: { type: 'number', minimum: 0, description: 'Amount the change expects now, euros (optional).' },
              },
              required: ['line', 'to'],
              additionalProperties: false,
            },
          },
        },
        required: ['title', 'scope', 'changes'],
        additionalProperties: false,
      },
      run: (a, ctx) => {
        const changes = Array.isArray(a['changes'])
          ? a['changes'].map((c) => {
              const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
              return { line: o['line'], to: o['to'], ...(o['from'] !== undefined ? { from: o['from'] } : {}) };
            })
          : a['changes'];
        const body = { title: a['title'], reason: a['reason'], scope: a['scope'], ...(str(a['period']) ? { period: str(a['period']) } : {}), changes };
        return call(ctx, 'POST', 'coach/proposals', { body });
      },
    },
  ];
}
