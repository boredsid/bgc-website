import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../../index';
import { getSupabase } from '../../supabase';
import { jsonResponse } from '../../validation';
import {
  MODEL_ID,
  REASONING_EFFORT,
  MIN_NEURONS_TO_START,
  MAX_SQL_TURNS,
  MAX_LLM_CALLS,
  MAX_RESULT_ROWS,
  MAX_LLM_SAMPLE_ROWS,
  MAX_HISTORY_TURNS,
  MAX_QUESTION_CHARS,
  getDailyNeuronLimit,
  getUtcDay,
  getNextUtcResetIso,
  type SuggestedAction,
} from './config';
import { validateReadOnlySql } from './sql-guard';
import { buildSystemInstructions, loadLiveDictionary } from './context';
import { callGptOss, parseModelAction, type ChartSpec, type LlmMessage } from './llm';

export interface AnalyticsBudget {
  model: string;
  reasoning_effort: string;
  utc_day: string;
  neurons_used: number;
  daily_limit: number;
  remaining_neurons: number;
  request_count: number;
  resets_at_utc: string;
  budget_exhausted: boolean;
}

export interface ExecutedSqlQuery {
  sql: string;
  purpose: string;
  row_count: number;
  duration_ms: number;
  error?: string;
}

interface SqlRpcResult {
  rows: Array<Record<string, unknown>>;
  columns: string[];
  row_count: number;
  truncated: boolean;
  duration_ms: number;
}

interface HistoryTurnInput {
  question: string;
  sql?: string | null;
  answer: string;
}

async function readDailyUsage(
  supabase: SupabaseClient,
  utcDay: string,
): Promise<{ neurons_used: number; request_count: number }> {
  const { data, error } = await supabase
    .from('ai_usage_daily')
    .select('neurons_used, request_count')
    .eq('utc_day', utcDay)
    .maybeSingle();

  if (error || !data) {
    return { neurons_used: 0, request_count: 0 };
  }
  return {
    neurons_used: Number((data as { neurons_used?: number }).neurons_used ?? 0),
    request_count: Number((data as { request_count?: number }).request_count ?? 0),
  };
}

function buildBudgetPayload(
  utcDay: string,
  neuronsUsed: number,
  requestCount: number,
  dailyLimit: number,
  now: Date = new Date(),
): AnalyticsBudget {
  const remaining = Math.max(0, dailyLimit - neuronsUsed);
  return {
    model: MODEL_ID,
    reasoning_effort: REASONING_EFFORT,
    utc_day: utcDay,
    neurons_used: neuronsUsed,
    daily_limit: dailyLimit,
    remaining_neurons: remaining,
    request_count: requestCount,
    resets_at_utc: getNextUtcResetIso(now),
    budget_exhausted: remaining < MIN_NEURONS_TO_START,
  };
}

/**
 * Compact summary of query results sent back to the LLM (max 20 sample rows +
 * numeric column totals/min/max) so full 500-row datasets don't burn neurons.
 */
export function summarizeResultForLlm(result: SqlRpcResult): Record<string, unknown> {
  const sampleRows = result.rows.slice(0, MAX_LLM_SAMPLE_ROWS);
  const summary: Record<string, unknown> = {
    columns: result.columns,
    row_count: result.row_count,
    truncated_at_500: result.truncated,
    sample_rows: sampleRows,
  };

  if (result.rows.length > MAX_LLM_SAMPLE_ROWS) {
    const numericStats: Record<string, { sum: number; min: number; max: number; non_null: number }> = {};
    for (const col of result.columns) {
      let nonNull = 0;
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      let allNumeric = true;
      for (const row of result.rows) {
        const val = row[col];
        if (val === null || val === undefined) continue;
        const num = typeof val === 'number' ? val : (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val) ? Number(val) : NaN);
        if (!Number.isFinite(num)) {
          allNumeric = false;
          break;
        }
        nonNull++;
        sum += num;
        if (num < min) min = num;
        if (num > max) max = num;
      }
      if (allNumeric && nonNull > 0) {
        numericStats[col] = {
          sum: Math.round(sum * 100) / 100,
          min: Math.round(min * 100) / 100,
          max: Math.round(max * 100) / 100,
          non_null: nonNull,
        };
      }
    }
    if (Object.keys(numericStats).length > 0) {
      summary.full_dataset_numeric_stats = numericStats;
    }
  }

  return summary;
}

/**
 * Ensures any chart spec returned by the LLM references real columns from the
 * executed SQL result; downgrades safely to `table` or `null` if mismatched.
 */
export function validateChartSpec(
  chart: ChartSpec | null,
  columns: string[],
  rowCount: number,
): ChartSpec | null {
  if (!chart || rowCount === 0 || columns.length === 0) return null;
  if (chart.type === 'table') return chart;

  const colSet = new Set(columns);
  const validYKeys = chart.yKeys.filter((y) => colSet.has(y.key));

  if (chart.type === 'kpi') {
    if (validYKeys.length === 0) return null;
    return { ...chart, xKey: '', yKeys: validYKeys.slice(0, 4) };
  }

  if (!chart.xKey || !colSet.has(chart.xKey) || validYKeys.length === 0) {
    return {
      type: 'table',
      title: chart.title || 'Results',
      xKey: '',
      yKeys: [],
    };
  }

  if (chart.type === 'pie') {
    return { ...chart, yKeys: validYKeys.slice(0, 1) };
  }

  return { ...chart, yKeys: validYKeys };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_RE.test(val.trim());
}

function sanitizeHistory(raw: unknown): HistoryTurnInput[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryTurnInput[] = [];
  for (const item of raw.slice(-MAX_HISTORY_TURNS)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const q = typeof rec.question === 'string' ? rec.question.trim().slice(0, 400) : '';
    const a = typeof rec.answer === 'string' ? rec.answer.trim().slice(0, 600) : '';
    const sql = typeof rec.sql === 'string' ? rec.sql.trim().slice(0, 800) : null;
    if (q && a) out.push({ question: q, answer: a, sql });
  }
  return out;
}

export async function handleAnalyticsBudget(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const now = new Date();
  const utcDay = getUtcDay(now);
  const dailyLimit = getDailyNeuronLimit(env);
  const usage = await readDailyUsage(supabase, utcDay);

  return jsonResponse({
    budget: buildBudgetPayload(utcDay, usage.neurons_used, usage.request_count, dailyLimit, now),
    ai_configured: Boolean(env.AI),
  });
}

export async function handleAnalyticsHistory(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '20', 10) || 20));

  const { data, error } = await supabase
    .from('ai_analytics_logs')
    .select('id, admin_email, question, status, neurons_used, duration_ms, created_at, thread_id')
    .in('status', ['ok', 'unsupported'])
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    return jsonResponse({ error: 'Failed to load Ask AI history' }, 500);
  }
  return jsonResponse({ history: data ?? [] });
}

export async function handleAnalyticsListThreads(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '30', 10) || 30));

  const { data, error } = await supabase
    .from('ai_analytics_threads')
    .select('id, admin_email, title, message_count, total_neurons, created_at, updated_at')
    .order('updated_at', { ascending: false })
    .limit(limit);

  if (error) {
    return jsonResponse({ error: 'Failed to load recent Ask AI chats' }, 500);
  }
  return jsonResponse({ threads: data ?? [] });
}

export async function handleAnalyticsGetThread(threadId: string, env: Env): Promise<Response> {
  if (!isValidUuid(threadId)) {
    return jsonResponse({ error: 'Invalid thread ID' }, 400);
  }

  const supabase = getSupabase(env);
  const [threadRes, msgsRes] = await Promise.all([
    supabase
      .from('ai_analytics_threads')
      .select('id, admin_email, title, message_count, total_neurons, created_at, updated_at')
      .eq('id', threadId)
      .maybeSingle(),
    supabase
      .from('ai_analytics_messages')
      .select(
        'id, thread_id, turn_index, admin_email, question, kind, answer, assumptions, suggested_actions, sql_queries, columns, rows, row_count, truncated, chart, input_tokens, output_tokens, neurons_used, duration_ms, created_at',
      )
      .eq('thread_id', threadId)
      .order('turn_index', { ascending: true }),
  ]);

  if (threadRes.error || msgsRes.error) {
    return jsonResponse({ error: 'Failed to load chat thread' }, 500);
  }
  if (!threadRes.data) {
    return jsonResponse({ error: 'Chat thread not found' }, 404);
  }

  return jsonResponse({
    thread: threadRes.data,
    messages: msgsRes.data ?? [],
  });
}

export async function handleAnalyticsDeleteThread(threadId: string, env: Env): Promise<Response> {
  if (!isValidUuid(threadId)) {
    return jsonResponse({ error: 'Invalid thread ID' }, 400);
  }

  const supabase = getSupabase(env);
  const { data, error } = await supabase
    .from('ai_analytics_threads')
    .delete()
    .eq('id', threadId)
    .select('id')
    .maybeSingle();

  if (error) {
    return jsonResponse({ error: 'Failed to delete chat thread' }, 500);
  }
  if (!data) {
    return jsonResponse({ error: 'Chat thread not found' }, 404);
  }

  return jsonResponse({ deleted: true, id: threadId });
}

export async function handleAnalyticsAsk(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  adminEmail: string,
): Promise<Response> {
  if (!env.AI) {
    return jsonResponse(
      { error: 'Workers AI binding is not configured on this Worker.' },
      503,
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body' }, 400);
  }

  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (!question) {
    return jsonResponse({ error: 'Please enter an analytics question.' }, 400);
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return jsonResponse({ error: `Question must be ${MAX_QUESTION_CHARS} characters or fewer.` }, 400);
  }

  const requestedThreadId = isValidUuid(body.thread_id) ? body.thread_id.trim() : null;
  let history = sanitizeHistory(body.history);
  const supabase = getSupabase(env);
  const startMs = Date.now();
  const now = new Date();
  const utcDay = getUtcDay(now);
  const dailyLimit = getDailyNeuronLimit(env);

  // If continuing a saved thread, load the latest turns authoritatively from Postgres
  // so reopened threads keep full multi-turn context across reloads.
  if (requestedThreadId) {
    const { data: priorMsgs } = await supabase
      .from('ai_analytics_messages')
      .select('question, answer, sql_queries, kind, turn_index')
      .eq('thread_id', requestedThreadId)
      .eq('kind', 'answer')
      .order('turn_index', { ascending: false })
      .limit(MAX_HISTORY_TURNS);

    if (Array.isArray(priorMsgs) && priorMsgs.length > 0) {
      history = [...priorMsgs]
        .reverse()
        .map((m) => {
          const rec = m as { question: string; answer: string; sql_queries?: Array<{ sql?: string; error?: string }> };
          const lastGoodSql = Array.isArray(rec.sql_queries)
            ? [...rec.sql_queries].reverse().find((s) => s && !s.error && typeof s.sql === 'string')?.sql ?? null
            : null;
          return {
            question: rec.question.slice(0, 400),
            answer: rec.answer.slice(0, 600),
            sql: lastGoodSql ? lastGoodSql.slice(0, 800) : null,
          };
        });
    }
  }

  // 1. Check daily neuron budget before invoking Workers AI.
  const currentUsage = await readDailyUsage(supabase, utcDay);
  const initialBudget = buildBudgetPayload(
    utcDay,
    currentUsage.neurons_used,
    currentUsage.request_count,
    dailyLimit,
    now,
  );

  if (initialBudget.budget_exhausted) {
    ctx.waitUntil(
      (async () => {
        await supabase.from('ai_analytics_logs').insert({
          admin_email: adminEmail,
          question,
          model: MODEL_ID,
          reasoning_effort: REASONING_EFFORT,
          sql_queries: [],
          status: 'budget_exceeded',
          error_message: 'Daily neuron limit reached',
          input_tokens: 0,
          output_tokens: 0,
          neurons_used: 0,
          duration_ms: Date.now() - startMs,
        });
      })(),
    );

    return jsonResponse(
      {
        error: 'Daily Ask AI limit reached (resets at 5:30 AM IST / 00:00 UTC).',
        code: 'daily_budget_exceeded',
        budget: initialBudget,
      },
      429,
    );
  }

  // 2. Build system instructions + cached live value dictionary.
  const dict = await loadLiveDictionary(supabase);
  const instructions = buildSystemInstructions(dict, now);

  const messages: LlmMessage[] = [];
  for (const h of history) {
    messages.push({ role: 'user', content: h.question });
    messages.push({
      role: 'assistant',
      content: h.sql
        ? `Previous SQL:\n${h.sql}\nPrevious answer:\n${h.answer}`
        : h.answer,
    });
  }
  messages.push({ role: 'user', content: question });

  // 3. Run bounded ReAct loop.
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalNeurons = 0;
  let sqlTurnsUsed = 0;
  const executedQueries: ExecutedSqlQuery[] = [];
  let latestResult: SqlRpcResult | null = null;

  let finalKind: 'answer' | 'unsupported' = 'answer';
  let finalAnswer = '';
  let finalAssumptions: string[] = [];
  let finalChart: ChartSpec | null = null;
  let finalSuggestedActions: SuggestedAction[] = [];
  let fatalError: string | null = null;

  try {
    for (let step = 0; step < MAX_LLM_CALLS; step++) {
      // Mid-loop budget guard so retries never breach the daily cap.
      if (step > 0 && currentUsage.neurons_used + totalNeurons >= dailyLimit - 100) {
        break;
      }

      const llmRes = await callGptOss(env.AI, { instructions, input: messages });
      totalInputTokens += llmRes.inputTokens;
      totalOutputTokens += llmRes.outputTokens;
      totalNeurons += llmRes.neurons;

      const parsed = parseModelAction(llmRes.rawText);

      if (!parsed) {
        // If we already have query data or this is the last step, fall back cleanly;
        // otherwise nudge the model once to emit valid JSON.
        if (step < MAX_LLM_CALLS - 1) {
          messages.push({ role: 'assistant', content: llmRes.rawText || '{}' });
          messages.push({
            role: 'user',
            content: 'Your previous reply was not valid JSON matching the required schema. Reply with ONLY a single valid JSON object (action: "query", "answer", or "unsupported").',
          });
          continue;
        }
        if (llmRes.rawText.trim()) {
          finalAnswer = llmRes.rawText.trim();
        } else {
          fatalError = 'Model returned an unreadable response.';
        }
        break;
      }

      if (parsed.action === 'unsupported') {
        finalKind = 'unsupported';
        finalAnswer = parsed.summary;
        finalSuggestedActions = parsed.suggested_actions;
        break;
      }

      if (parsed.action === 'answer') {
        finalKind = 'answer';
        finalAnswer = parsed.summary;
        finalAssumptions = parsed.assumptions;
        finalChart = latestResult
          ? validateChartSpec(parsed.chart, latestResult.columns, latestResult.row_count)
          : null;
        break;
      }

      // action === 'query'
      if (sqlTurnsUsed >= MAX_SQL_TURNS) {
        messages.push({ role: 'assistant', content: JSON.stringify(parsed) });
        messages.push({
          role: 'user',
          content: 'Maximum SQL query turns reached. Reply now with action "answer" using the data already retrieved.',
        });
        continue;
      }

      sqlTurnsUsed++;
      messages.push({ role: 'assistant', content: JSON.stringify(parsed) });

      const validation = validateReadOnlySql(parsed.sql);
      if (!validation.ok) {
        executedQueries.push({
          sql: parsed.sql,
          purpose: parsed.purpose,
          row_count: 0,
          duration_ms: 0,
          error: validation.error,
        });
        messages.push({
          role: 'user',
          content: `SQL validation failed: ${validation.error}. Rewrite as a single read-only SELECT/WITH query with no comments or semicolons.`,
        });
        continue;
      }

      const { data: rpcData, error: rpcError } = await supabase.rpc('run_analytics_sql', {
        p_sql: validation.sql,
        p_max_rows: MAX_RESULT_ROWS,
      });

      if (rpcError || !rpcData) {
        const errMsg = rpcError?.message || 'Query execution failed';
        executedQueries.push({
          sql: validation.sql,
          purpose: parsed.purpose,
          row_count: 0,
          duration_ms: 0,
          error: errMsg,
        });
        messages.push({
          role: 'user',
          content: `PostgreSQL error executing query: ${errMsg}. Fix the SQL (remember default search_path is analytics; do not use public. prefix) and try again, or return action "answer" explaining the issue.`,
        });
        continue;
      }

      const resObj = rpcData as SqlRpcResult;
      const normalizedResult: SqlRpcResult = {
        rows: Array.isArray(resObj.rows) ? resObj.rows : [],
        columns: Array.isArray(resObj.columns) ? resObj.columns : [],
        row_count: Number(resObj.row_count ?? 0),
        truncated: Boolean(resObj.truncated),
        duration_ms: Number(resObj.duration_ms ?? 0),
      };

      latestResult = normalizedResult;
      executedQueries.push({
        sql: validation.sql,
        purpose: parsed.purpose,
        row_count: normalizedResult.row_count,
        duration_ms: normalizedResult.duration_ms,
      });

      const llmPayload = summarizeResultForLlm(normalizedResult);
      const hint = normalizedResult.row_count === 0 && sqlTurnsUsed < MAX_SQL_TURNS
        ? 'The query returned 0 rows. If you filtered by an event, venue, category, or name that might be spelled differently, consider running one exploratory SELECT DISTINCT query; otherwise reply with action "answer".'
        : 'Reply with action "answer" summarizing these results and choosing an appropriate chart spec (matching exact column names).';

      messages.push({
        role: 'user',
        content: `Query result:\n${JSON.stringify(llmPayload)}\n\n${hint}`,
      });
    }
  } catch (err) {
    fatalError = err instanceof Error ? err.message : 'Unexpected Workers AI error';
  }

  // Graceful fallback if query ran successfully but loop exited before final answer JSON.
  if (!fatalError && !finalAnswer && latestResult) {
    finalAnswer = latestResult.row_count > 0
      ? `Found ${latestResult.row_count}${latestResult.truncated ? '+' : ''} matching row${latestResult.row_count === 1 ? '' : 's'}. Review the results table below.`
      : 'No matching records were found for that query.';
    finalChart = latestResult.row_count > 0
      ? { type: 'table', title: 'Query Results', xKey: '', yKeys: [] }
      : null;
  }

  // 4. Record neuron usage synchronously so the daily budget is immediately accurate.
  let updatedUsed = currentUsage.neurons_used + totalNeurons;
  let updatedCount = currentUsage.request_count + 1;
  if (totalNeurons > 0) {
    const { data: recData } = await supabase.rpc('ai_record_usage', {
      p_utc_day: utcDay,
      p_neurons: totalNeurons,
      p_input_tokens: totalInputTokens,
      p_output_tokens: totalOutputTokens,
      p_requests: 1,
    });
    if (recData && typeof recData === 'object') {
      const row = recData as { neurons_used?: number; request_count?: number };
      if (typeof row.neurons_used === 'number') updatedUsed = row.neurons_used;
      if (typeof row.request_count === 'number') updatedCount = row.request_count;
    }
  }

  const updatedBudget = buildBudgetPayload(utcDay, updatedUsed, updatedCount, dailyLimit, now);
  const durationMs = Math.max(0, Date.now() - startMs);

  // 5. Persist conversation thread & message snapshot synchronously on success
  // so reopening or continuing the thread never loses history.
  let savedThreadId: string | null = requestedThreadId;
  let savedMessageId: string | null = null;
  if (!fatalError && finalAnswer) {
    const { data: appendData } = await supabase.rpc('ai_append_thread_message', {
      p_thread_id: requestedThreadId,
      p_admin_email: adminEmail,
      p_question: question,
      p_kind: finalKind,
      p_answer: finalAnswer,
      p_assumptions: finalAssumptions,
      p_suggested_actions: finalSuggestedActions,
      p_sql_queries: executedQueries,
      p_columns: latestResult?.columns ?? [],
      p_rows: latestResult?.rows ?? [],
      p_row_count: latestResult?.row_count ?? 0,
      p_truncated: latestResult?.truncated ?? false,
      p_chart: finalChart,
      p_input_tokens: totalInputTokens,
      p_output_tokens: totalOutputTokens,
      p_neurons_used: totalNeurons,
      p_duration_ms: durationMs,
    });
    if (appendData && typeof appendData === 'object') {
      const rec = appendData as { thread_id?: string; message_id?: string };
      if (typeof rec.thread_id === 'string') savedThreadId = rec.thread_id;
      if (typeof rec.message_id === 'string') savedMessageId = rec.message_id;
    }
  }

  // 6. Audit log asynchronously.
  const logStatus = fatalError ? 'error' : (finalKind === 'unsupported' ? 'unsupported' : 'ok');
  ctx.waitUntil(
    (async () => {
      await supabase.from('ai_analytics_logs').insert({
        admin_email: adminEmail,
        question,
        model: MODEL_ID,
        reasoning_effort: REASONING_EFFORT,
        sql_queries: executedQueries,
        status: logStatus,
        error_message: fatalError,
        input_tokens: totalInputTokens,
        output_tokens: totalOutputTokens,
        neurons_used: totalNeurons,
        duration_ms: durationMs,
        thread_id: savedThreadId,
      });
    })(),
  );

  if (fatalError) {
    return jsonResponse(
      {
        error: 'Ask AI could not complete this request. Please try rephrasing or try again.',
        detail: fatalError,
        sql_queries: executedQueries,
        budget: updatedBudget,
      },
      502,
    );
  }

  return jsonResponse({
    thread_id: savedThreadId,
    message_id: savedMessageId,
    kind: finalKind,
    answer: finalAnswer,
    assumptions: finalAssumptions,
    suggested_actions: finalSuggestedActions,
    sql_queries: executedQueries,
    rows: latestResult?.rows ?? [],
    columns: latestResult?.columns ?? [],
    row_count: latestResult?.row_count ?? 0,
    truncated: latestResult?.truncated ?? false,
    chart: finalChart,
    usage: {
      input_tokens: totalInputTokens,
      output_tokens: totalOutputTokens,
      neurons_used: totalNeurons,
      duration_ms: durationMs,
    },
    budget: updatedBudget,
  });
}
