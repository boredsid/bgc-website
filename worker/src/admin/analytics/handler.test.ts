import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Env } from '../../index';
import {
  handleAnalyticsAsk,
  handleAnalyticsBudget,
  handleAnalyticsListThreads,
  handleAnalyticsGetThread,
  handleAnalyticsDeleteThread,
  summarizeResultForLlm,
  validateChartSpec,
} from './handler';
import { resetLiveDictionaryCacheForTest } from './context';
import { extractTextFromAiResponse, parseModelAction } from './llm';

const mockGetSupabase = vi.fn();
vi.mock('../../supabase', () => ({
  getSupabase: (...args: unknown[]) => mockGetSupabase(...args),
}));

function makeSupabaseMock(opts?: {
  dailyNeuronsUsed?: number;
  dailyRequestCount?: number;
  sqlRpcImpl?: (args: { p_sql: string; p_max_rows: number }) => Promise<{ data: unknown; error: unknown }>;
  threads?: Array<Record<string, unknown>>;
  messages?: Array<Record<string, unknown>>;
}) {
  const insertedLogs: unknown[] = [];
  const recordedUsageCalls: unknown[] = [];
  const appendedMessages: unknown[] = [];
  let neuronsUsed = opts?.dailyNeuronsUsed ?? 0;
  let requestCount = opts?.dailyRequestCount ?? 0;
  const threads = [...(opts?.threads ?? [])];
  const messages = [...(opts?.messages ?? [])];

  const client = {
    from(table: string) {
      if (table === 'ai_usage_daily') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { neurons_used: neuronsUsed, request_count: requestCount },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'ai_analytics_logs') {
        return {
          insert: async (row: unknown) => {
            insertedLogs.push(row);
            return { data: null, error: null };
          },
          select: () => ({
            in: () => ({
              order: () => ({
                limit: async () => ({ data: insertedLogs, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'ai_analytics_threads') {
        return {
          select: () => ({
            order: () => ({
              limit: async () => ({ data: threads, error: null }),
            }),
            eq: (_col: string, val: string) => ({
              maybeSingle: async () => ({
                data: threads.find((t) => t.id === val) ?? null,
                error: null,
              }),
            }),
          }),
          delete: () => ({
            eq: (_col: string, val: string) => ({
              select: () => ({
                maybeSingle: async () => {
                  const idx = threads.findIndex((t) => t.id === val);
                  if (idx === -1) return { data: null, error: null };
                  const [removed] = threads.splice(idx, 1);
                  return { data: { id: removed.id }, error: null };
                },
              }),
            }),
          }),
        };
      }
      if (table === 'ai_analytics_messages') {
        return {
          select: () => ({
            eq: (_col: string, threadIdVal: string) => ({
              eq: (_col2: string, kindVal: string) => ({
                order: () => ({
                  limit: async () => ({
                    data: messages
                      .filter((m) => m.thread_id === threadIdVal && m.kind === kindVal)
                      .sort((a, b) => Number(b.turn_index) - Number(a.turn_index)),
                    error: null,
                  }),
                }),
              }),
              order: async () => ({
                data: messages
                  .filter((m) => m.thread_id === threadIdVal)
                  .sort((a, b) => Number(a.turn_index) - Number(b.turn_index)),
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'events') {
        return {
          select: () => ({
            eq: async () => ({
              data: [
                { venue_name: 'Third Wave Coffee', venue_area: 'Indiranagar' },
                { venue_name: 'Dialogues Cafe', venue_area: 'Koramangala' },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === 'finance_categories') {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [{ name: 'Event Tickets', transaction_type: 'income' }],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'finance_accounts') {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [{ name: 'Razorpay', account_type: 'organisation', system_role: 'razorpay_clearing' }],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'guild_plans') {
        return {
          select: () => ({
            order: () => ({
              order: async () => ({
                data: [{ tier: 'adventurer', kind: 'member', version: 2, name: 'Adventurer', price_inr: 2499, on_sale: true }],
                error: null,
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === 'run_analytics_sql') {
        if (opts?.sqlRpcImpl) {
          return opts.sqlRpcImpl(args as { p_sql: string; p_max_rows: number });
        }
        return {
          data: {
            rows: [
              { name: 'Asha', events_attended: 12, total_seats: 15 },
              { name: 'Vikram', events_attended: 9, total_seats: 10 },
            ],
            columns: ['name', 'events_attended', 'total_seats'],
            row_count: 2,
            truncated: false,
            duration_ms: 14,
          },
          error: null,
        };
      }
      if (name === 'ai_record_usage') {
        recordedUsageCalls.push(args);
        neuronsUsed += Number(args.p_neurons ?? 0);
        requestCount += Number(args.p_requests ?? 0);
        return {
          data: { neurons_used: neuronsUsed, request_count: requestCount },
          error: null,
        };
      }
      if (name === 'ai_append_thread_message') {
        appendedMessages.push(args);
        const tid = (args.p_thread_id as string | null) ?? '11111111-1111-4111-8111-111111111111';
        return {
          data: {
            thread_id: tid,
            message_id: '22222222-2222-4222-8222-222222222222',
            turn_index: appendedMessages.length,
          },
          error: null,
        };
      }
      throw new Error(`Unexpected rpc: ${name}`);
    },
  };

  return { client, insertedLogs, recordedUsageCalls, appendedMessages };
}

function makeCtx(): ExecutionContext {
  return {
    waitUntil: vi.fn((p: Promise<unknown>) => {
      void p;
    }),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;
}

function makeEnv(aiRun?: ReturnType<typeof vi.fn>, limit = '9500'): Env {
  return {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'key',
    UPI_ID: 'bgc@upi',
    APPS_SCRIPT_URL: '',
    APPS_SCRIPT_SECRET: '',
    BGC_SITE_URL: 'https://boardgamecompany.in',
    CF_ACCESS_TEAM_DOMAIN: 'test',
    CF_ACCESS_AUD: 'aud',
    ADMIN_EMAILS: 'admin@boardgamecompany.in',
    ENVIRONMENT: 'test',
    REPLAY_TO_BGC_SECRET: 's',
    REPLAY_WORKER_URL: 'https://api.replaycon.in',
    DRIVE_API_KEY: 'k',
    EVENT_PHOTOS_FOLDER_ID: 'f',
    AI: aiRun ? ({ run: aiRun } as unknown as Ai) : undefined,
    AI_ANALYTICS_DAILY_NEURON_LIMIT: limit,
  };
}

describe('Ask AI analytics handler & helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLiveDictionaryCacheForTest();
  });

  it('extracts Responses API output text and parses fenced JSON actions cleanly', () => {
    const text = extractTextFromAiResponse({
      output: [
        { type: 'reasoning', summary: [{ text: 'thinking...' }] },
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: '```json\n{"action":"query","sql":"SELECT 1 AS n","purpose":"Check"}\n```',
            },
          ],
        },
      ],
    });
    const action = parseModelAction(text);
    expect(action).toEqual({ action: 'query', sql: 'SELECT 1 AS n', purpose: 'Check' });
  });

  it('samples large SQL results to 20 rows for the LLM while attaching full numeric stats', () => {
    const rows = Array.from({ length: 45 }, (_, i) => ({ label: `Item ${i + 1}`, seats: i + 1 }));
    const summary = summarizeResultForLlm({
      rows,
      columns: ['label', 'seats'],
      row_count: 45,
      truncated: false,
      duration_ms: 12,
    });
    expect((summary.sample_rows as unknown[]).length).toBe(20);
    expect(summary.row_count).toBe(45);
    expect((summary.full_dataset_numeric_stats as Record<string, { sum: number }>).seats.sum).toBe(1035);
  });

  it('downgrades mismatched chart specs safely to table', () => {
    const valid = validateChartSpec(
      {
        type: 'horizontal_bar',
        title: 'Top Regulars',
        xKey: 'name',
        yKeys: [{ key: 'events_attended', label: 'Events', format: 'int' }],
      },
      ['name', 'events_attended'],
      2,
    );
    expect(valid?.type).toBe('horizontal_bar');

    const bad = validateChartSpec(
      {
        type: 'bar',
        title: 'Bad',
        xKey: 'missing_col',
        yKeys: [{ key: 'nope', label: 'Nope', format: 'int' }],
      },
      ['name', 'events_attended'],
      2,
    );
    expect(bad?.type).toBe('table');
  });

  it('runs a full SQL -> chart answer flow with medium reasoning and records neuron usage', async () => {
    const sb = makeSupabaseMock({ dailyNeuronsUsed: 1000, dailyRequestCount: 2 });
    mockGetSupabase.mockReturnValue(sb.client);

    const aiRun = vi
      .fn()
      .mockResolvedValueOnce({
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  action: 'query',
                  sql: "SELECT u.name, COUNT(DISTINCT r.event_id) AS events_attended, SUM(r.seats) AS total_seats FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.payment_status = 'confirmed' GROUP BY u.id, u.name ORDER BY events_attended DESC LIMIT 10",
                  purpose: 'Find most regular attendees by distinct events attended',
                }),
              },
            ],
          },
        ],
        usage: { input_tokens: 3500, output_tokens: 600 },
      })
      .mockResolvedValueOnce({
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  action: 'answer',
                  summary: 'Asha leads with 12 distinct events attended, followed by Vikram with 9.',
                  assumptions: ['Counted distinct confirmed events per person, excluding unpaid checkout holds.'],
                  chart: {
                    type: 'horizontal_bar',
                    title: 'Top Regular Attendees',
                    xKey: 'name',
                    yKeys: [{ key: 'events_attended', label: 'Events attended', format: 'int' }],
                  },
                }),
              },
            ],
          },
        ],
        usage: { input_tokens: 4200, output_tokens: 500 },
      });

    const req = new Request('https://api.boardgamecompany.in/api/admin/analytics/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Who are our most regular attendees?' }),
    });

    const res = await handleAnalyticsAsk(req, makeEnv(aiRun), makeCtx(), 'admin@boardgamecompany.in');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;

    expect(body.kind).toBe('answer');
    expect(body.answer).toContain('Asha leads');
    expect(body.rows).toHaveLength(2);
    expect(body.chart.type).toBe('horizontal_bar');
    expect(body.sql_queries).toHaveLength(1);
    expect(body.usage.neurons_used).toBeGreaterThan(0);
    expect(sb.recordedUsageCalls).toHaveLength(1);

    // Verify medium reasoning effort was passed to @cf/openai/gpt-oss-120b
    expect(aiRun).toHaveBeenCalledWith(
      '@cf/openai/gpt-oss-120b',
      expect.objectContaining({
        reasoning: { effort: 'medium' },
      }),
    );
  });

  it('handles write requests without running SQL and returns only allowlisted action buttons', async () => {
    const sqlSpy = vi.fn();
    const sb = makeSupabaseMock({ sqlRpcImpl: sqlSpy });
    mockGetSupabase.mockReturnValue(sb.client);

    const aiRun = vi.fn().mockResolvedValueOnce({
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                action: 'unsupported',
                summary: "I can only run read-only analytics and can't add registrations. You can add Priya's booking directly in Bookings.",
                suggested_actions: [
                  { label: 'Add a booking', route: '/bookings/new' },
                  { label: 'Bad external link', route: 'https://evil.test' },
                  { label: 'Open Events', route: '/events' },
                ],
              }),
            },
          ],
        },
      ],
      usage: { input_tokens: 3000, output_tokens: 250 },
    });

    const req = new Request('https://api.boardgamecompany.in/api/admin/analytics/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Can you add a registration for Priya for Saturday?' }),
    });

    const res = await handleAnalyticsAsk(req, makeEnv(aiRun), makeCtx(), 'admin@boardgamecompany.in');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;

    expect(sqlSpy).not.toHaveBeenCalled();
    expect(body.kind).toBe('unsupported');
    expect(body.sql_queries).toEqual([]);
    expect(body.suggested_actions).toEqual([
      { label: 'Add a booking', route: '/bookings/new' },
      { label: 'Open Events', route: '/events' },
    ]);
  });

  it('self-corrects when the first SQL query errors in PostgreSQL', async () => {
    const sqlSpy = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'column "bad_col" does not exist' } })
      .mockResolvedValueOnce({
        data: {
          rows: [{ active_members: 42 }],
          columns: ['active_members'],
          row_count: 1,
          truncated: false,
          duration_ms: 8,
        },
        error: null,
      });
    const sb = makeSupabaseMock({ sqlRpcImpl: sqlSpy });
    mockGetSupabase.mockReturnValue(sb.client);

    const aiRun = vi
      .fn()
      .mockResolvedValueOnce({
        output_text: JSON.stringify({ action: 'query', sql: 'SELECT bad_col FROM guild_members', purpose: 'Try 1' }),
        usage: { input_tokens: 2000, output_tokens: 200 },
      })
      .mockResolvedValueOnce({
        output_text: JSON.stringify({
          action: 'query',
          sql: 'SELECT COUNT(DISTINCT user_id) AS active_members FROM guild_members WHERE is_active_paid_now = true',
          purpose: 'Retry with valid column',
        }),
        usage: { input_tokens: 2400, output_tokens: 220 },
      })
      .mockResolvedValueOnce({
        output_text: JSON.stringify({
          action: 'answer',
          summary: 'There are currently 42 active paying Guild Path members.',
          assumptions: ['Excluded free Community Host perks.'],
          chart: {
            type: 'kpi',
            title: 'Active Paying Guild Members',
            xKey: '',
            yKeys: [{ key: 'active_members', label: 'Active Members', format: 'int' }],
          },
        }),
        usage: { input_tokens: 2600, output_tokens: 260 },
      });

    const req = new Request('https://api.boardgamecompany.in/api/admin/analytics/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How many active paying Guild members do we have?' }),
    });

    const res = await handleAnalyticsAsk(req, makeEnv(aiRun), makeCtx(), 'admin@boardgamecompany.in');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.sql_queries).toHaveLength(2);
    expect(body.sql_queries[0].error).toContain('bad_col');
    expect(body.sql_queries[1].row_count).toBe(1);
    expect(body.chart.type).toBe('kpi');
  });

  it('hard-blocks with 429 before calling Workers AI when daily neuron budget is exhausted', async () => {
    const sb = makeSupabaseMock({ dailyNeuronsUsed: 9200, dailyRequestCount: 16 });
    mockGetSupabase.mockReturnValue(sb.client);
    const aiRun = vi.fn();

    const req = new Request('https://api.boardgamecompany.in/api/admin/analytics/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Monthly revenue?' }),
    });

    const res = await handleAnalyticsAsk(req, makeEnv(aiRun, '9500'), makeCtx(), 'admin@boardgamecompany.in');
    expect(res.status).toBe(429);
    expect(aiRun).not.toHaveBeenCalled();
    const body = (await res.json()) as Record<string, any>;
    expect(body.code).toBe('daily_budget_exceeded');
    expect(body.budget.budget_exhausted).toBe(true);
  });

  it('returns current budget status cleanly from handleAnalyticsBudget', async () => {
    const sb = makeSupabaseMock({ dailyNeuronsUsed: 2500, dailyRequestCount: 5 });
    mockGetSupabase.mockReturnValue(sb.client);

    const res = await handleAnalyticsBudget(makeEnv(vi.fn(), '9500'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.ai_configured).toBe(true);
    expect(body.budget.remaining_neurons).toBe(7000);
    expect(body.budget.budget_exhausted).toBe(false);
    expect(body.budget.reasoning_effort).toBe('medium');
  });

  it('persists new and follow-up turns into threads and supports list/get/delete thread endpoints', async () => {
    const threadId = '11111111-1111-4111-8111-111111111111';
    const sb = makeSupabaseMock({
      threads: [
        {
          id: threadId,
          admin_email: 'admin@boardgamecompany.in',
          title: 'Who are our most regular attendees?',
          message_count: 1,
          total_neurons: 200,
          created_at: '2026-12-17T10:00:00Z',
          updated_at: '2026-12-17T10:00:00Z',
        },
      ],
      messages: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          thread_id: threadId,
          turn_index: 1,
          admin_email: 'admin@boardgamecompany.in',
          question: 'Who are our most regular attendees?',
          kind: 'answer',
          answer: 'Asha leads with 12 events.',
          sql_queries: [{ sql: 'SELECT u.name FROM users u', purpose: 'Top regulars', row_count: 2, duration_ms: 8 }],
          columns: ['name'],
          rows: [{ name: 'Asha' }],
          row_count: 1,
          truncated: false,
          chart: null,
          neurons_used: 200,
          duration_ms: 1500,
          created_at: '2026-12-17T10:00:00Z',
        },
      ],
    });
    mockGetSupabase.mockReturnValue(sb.client);

    // 1. Follow-up question loads server-side thread history and appends turn
    const aiRun = vi.fn().mockResolvedValueOnce({
      output_text: JSON.stringify({
        action: 'answer',
        summary: 'Filtering to this year, Asha attended 8 events.',
        assumptions: ['Filtered to 2026 events'],
        chart: null,
      }),
      usage: { input_tokens: 2100, output_tokens: 180 },
    });

    const askReq = new Request('https://api.boardgamecompany.in/api/admin/analytics/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Only for this year?', thread_id: threadId }),
    });
    const askRes = await handleAnalyticsAsk(askReq, makeEnv(aiRun), makeCtx(), 'admin@boardgamecompany.in');
    expect(askRes.status).toBe(200);
    const askBody = (await askRes.json()) as Record<string, any>;
    expect(askBody.thread_id).toBe(threadId);
    expect(sb.appendedMessages).toHaveLength(1);
    // Verify server hydrated prior turn into LLM input
    const aiCallInput = aiRun.mock.calls[0][1].input as Array<{ role: string; content: string }>;
    expect(aiCallInput[0].content).toBe('Who are our most regular attendees?');
    expect(aiCallInput[1].content).toContain('Asha leads with 12 events.');
    expect(aiCallInput[2].content).toBe('Only for this year?');

    // 2. List threads
    const listRes = await handleAnalyticsListThreads(
      new URL('https://api.boardgamecompany.in/api/admin/analytics/threads?limit=10'),
      makeEnv(),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { threads: Array<{ id: string }> };
    expect(listBody.threads).toHaveLength(1);

    // 3. Get thread with messages
    const getRes = await handleAnalyticsGetThread(threadId, makeEnv());
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { thread: { id: string }; messages: unknown[] };
    expect(getBody.thread.id).toBe(threadId);
    expect(getBody.messages).toHaveLength(1);

    // 4. Reject invalid UUID cleanly
    const badRes = await handleAnalyticsGetThread('not-a-uuid', makeEnv());
    expect(badRes.status).toBe(400);

    // 5. Delete thread
    const delRes = await handleAnalyticsDeleteThread(threadId, makeEnv());
    expect(delRes.status).toBe(200);
    const missingRes = await handleAnalyticsGetThread(threadId, makeEnv());
    expect(missingRes.status).toBe(404);
  });
});
