import {
  MODEL_ID,
  REASONING_EFFORT,
  MAX_OUTPUT_TOKENS,
  computeNeurons,
  sanitizeSuggestedActions,
  type SuggestedAction,
} from './config';

export type ChartType = 'kpi' | 'bar' | 'horizontal_bar' | 'line' | 'area' | 'pie' | 'table';
export type ValueFormat = 'inr' | 'int' | 'decimal' | 'pct';

export interface ChartSeries {
  key: string;
  label: string;
  format: ValueFormat;
}

export interface ChartSpec {
  type: ChartType;
  title: string;
  xKey: string;
  yKeys: ChartSeries[];
  stacked?: boolean;
}

export type ModelAction =
  | { action: 'query'; sql: string; purpose: string }
  | { action: 'answer'; summary: string; assumptions: string[]; chart: ChartSpec | null }
  | { action: 'unsupported'; summary: string; suggested_actions: SuggestedAction[] };

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmCallResult {
  rawText: string;
  inputTokens: number;
  outputTokens: number;
  neurons: number;
  estimatedUsage: boolean;
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.5));
}

/**
 * Extracts assistant text across Cloudflare Workers AI Responses API (`output[]`),
 * Chat Completions (`choices[]`), and legacy (`response`) return shapes.
 */
export function extractTextFromAiResponse(res: unknown): string {
  if (!res) return '';
  if (typeof res === 'string') return res;
  if (typeof res !== 'object') return '';

  const obj = res as Record<string, unknown>;

  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text;
  }

  // OpenAI Responses API shape: output: [{ type: 'reasoning', ... }, { type: 'message', content: [{ type: 'output_text', text }] }]
  if (Array.isArray(obj.output)) {
    const messageParts: string[] = [];
    for (const item of obj.output) {
      if (!item || typeof item !== 'object') continue;
      const it = item as Record<string, unknown>;
      if (it.type === 'message' && Array.isArray(it.content)) {
        for (const c of it.content) {
          if (typeof c === 'string') {
            messageParts.push(c);
          } else if (c && typeof c === 'object') {
            const co = c as Record<string, unknown>;
            if (typeof co.text === 'string') messageParts.push(co.text);
          }
        }
      } else if (it.type === 'output_text' && typeof it.text === 'string') {
        messageParts.push(it.text);
      }
    }
    if (messageParts.length > 0) return messageParts.join('\n').trim();
  }

  // Chat Completions shape
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === 'string') return msg.content;
    if (typeof first?.text === 'string') return first.text;
  }

  // Legacy Workers AI shape
  if (typeof obj.response === 'string') return obj.response;
  if (obj.result && typeof obj.result === 'object') {
    return extractTextFromAiResponse(obj.result);
  }

  return '';
}

export function extractUsageFromAiResponse(
  res: unknown,
  fallbackInputText: string,
  fallbackOutputText: string,
): { inputTokens: number; outputTokens: number; estimated: boolean } {
  const obj = res && typeof res === 'object' ? (res as Record<string, unknown>) : null;
  const usageObj =
    (obj?.usage && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : null)
    ?? (obj?.result && typeof obj.result === 'object' && (obj.result as Record<string, unknown>).usage
      ? ((obj.result as Record<string, unknown>).usage as Record<string, unknown>)
      : null);

  if (usageObj) {
    const rawIn = usageObj.input_tokens ?? usageObj.prompt_tokens;
    const rawOut = usageObj.output_tokens ?? usageObj.completion_tokens;
    const inNum = typeof rawIn === 'number' && Number.isFinite(rawIn) ? rawIn : null;
    const outNum = typeof rawOut === 'number' && Number.isFinite(rawOut) ? rawOut : null;
    if (inNum !== null || outNum !== null) {
      return {
        inputTokens: inNum ?? estimateTokens(fallbackInputText),
        outputTokens: outNum ?? estimateTokens(fallbackOutputText),
        estimated: inNum === null || outNum === null,
      };
    }
  }

  // Conservative fallback if Workers AI ever omits `usage` (include 1.5x output
  // buffer to account for hidden medium reasoning tokens).
  return {
    inputTokens: estimateTokens(fallbackInputText),
    outputTokens: Math.ceil(estimateTokens(fallbackOutputText) * 1.5),
    estimated: true,
  };
}

export async function callGptOss(
  ai: Ai,
  params: {
    instructions: string;
    input: LlmMessage[];
  },
): Promise<LlmCallResult> {
  const payload = {
    instructions: params.instructions,
    input: params.input,
    reasoning: { effort: REASONING_EFFORT },
    max_output_tokens: MAX_OUTPUT_TOKENS,
  };

  // Cast cleanly since older @cloudflare/workers-types versions don't enumerate newer model IDs.
  const rawRes = await (ai as unknown as {
    run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
  }).run(MODEL_ID, payload);

  const rawText = extractTextFromAiResponse(rawRes);
  const inputConcat = params.instructions + '\n' + params.input.map((m) => m.content).join('\n');
  const usage = extractUsageFromAiResponse(rawRes, inputConcat, rawText);
  const neurons = computeNeurons(usage.inputTokens, usage.outputTokens);

  return {
    rawText,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    neurons,
    estimatedUsage: usage.estimated,
  };
}

const VALID_CHART_TYPES = new Set<ChartType>([
  'kpi',
  'bar',
  'horizontal_bar',
  'line',
  'area',
  'pie',
  'table',
]);

const VALID_FORMATS = new Set<ValueFormat>(['inr', 'int', 'decimal', 'pct']);

function parseChartSpec(raw: unknown): ChartSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const type = typeof obj.type === 'string' && VALID_CHART_TYPES.has(obj.type as ChartType)
    ? (obj.type as ChartType)
    : null;
  if (!type) return null;

  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 120) : '';
  const xKey = typeof obj.xKey === 'string' ? obj.xKey.trim() : '';
  const yKeysRaw = Array.isArray(obj.yKeys) ? obj.yKeys : [];
  const yKeys: ChartSeries[] = [];
  for (const item of yKeysRaw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const key = typeof s.key === 'string' ? s.key.trim() : '';
    if (!key) continue;
    const label = typeof s.label === 'string' && s.label.trim() ? s.label.trim().slice(0, 60) : key;
    const format = typeof s.format === 'string' && VALID_FORMATS.has(s.format as ValueFormat)
      ? (s.format as ValueFormat)
      : 'int';
    yKeys.push({ key, label, format });
    if (yKeys.length >= 6) break;
  }

  return {
    type,
    title,
    xKey,
    yKeys,
    stacked: Boolean(obj.stacked),
  };
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Strip optional ```json ... ``` fences.
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to balanced-brace extraction.
  }

  const start = candidate.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const slice = candidate.slice(start, i + 1);
        try {
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

export function parseModelAction(rawText: string): ModelAction | null {
  const obj = extractFirstJsonObject(rawText);
  if (!obj) return null;

  const action = typeof obj.action === 'string' ? obj.action.trim().toLowerCase() : '';

  if (action === 'query') {
    const sql = typeof obj.sql === 'string' ? obj.sql.trim() : '';
    if (!sql) return null;
    const purpose = typeof obj.purpose === 'string' ? obj.purpose.trim().slice(0, 200) : 'Query analytics data';
    return { action: 'query', sql, purpose };
  }

  if (action === 'unsupported') {
    const summary = typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim()
      : 'I can only answer read-only analytics questions and cannot make changes to your data.';
    const suggested_actions = sanitizeSuggestedActions(obj.suggested_actions);
    return { action: 'unsupported', summary, suggested_actions };
  }

  if (action === 'answer') {
    const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
    if (!summary) return null;
    const assumptions = Array.isArray(obj.assumptions)
      ? obj.assumptions
        .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
        .map((a) => a.trim().slice(0, 240))
        .slice(0, 8)
      : [];
    const chart = parseChartSpec(obj.chart);
    return { action: 'answer', summary, assumptions, chart };
  }

  return null;
}
