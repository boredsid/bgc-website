import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../index';
import { checkReply, splitForInstagram } from './checks';
import type { AlertKind } from './alerts';
import type { Knowledge } from './knowledge';
import { buildSystem, HAND_OFF_TOPICS, isNewConversation, renderChat, type ChatLine, type HandOffTopic, type Referral } from './prompt';
import type { BotSettings } from './settings';

// Turns a chat into a decision. Reads nothing and sends nothing, so Admin's
// "Try it" can use it as is.

const TIMEOUT_MS = 12_000;

/** What "Answer quality" in Admin means. Prices are US$ per million tokens. */
const QUALITY = {
  standard: {
    model: 'claude-haiku-5-5', maxTokens: 2000,
    price: { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
  },
  higher: {
    model: 'claude-sonnet-5-6', maxTokens: 4000,
    price: { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  },
} as const;

const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['reply', 'hand_off', 'ignore'] },
    topic: { type: 'string', enum: [...HAND_OFF_TOPICS] },
    reason: { type: 'string' },
    reply: { type: 'string' },
  },
  required: ['action', 'topic', 'reason', 'reply'],
  additionalProperties: false,
};

export interface Usage { inputTokens: number; cachedTokens: number; outputTokens: number; costUsd: number }

export type Decision =
  | { action: 'reply'; text: string }
  | { action: 'ignore' }
  | { action: 'hand_off'; code: HandOffTopic | 'reply_check_failed' | 'system_error'; reason: string; alert?: AlertKind }
  /** Claude is busy or slow. Worth another go in a few minutes. */
  | { action: 'retry'; reason: string };

export interface ReplyInput {
  settings: Pick<BotSettings, 'voice_notes' | 'quality' | 'intro_enabled' | 'intro_line'>;
  knowledge: Knowledge;
  chat: ChatLine[];
  referral: Referral | null;
  /** Say it's a bot: first reply, or first since a person was here. */
  introduce: boolean;
}

/** The admin's intro line goes above the reply, so it takes the place of a hello. */
const introLine = ({ introduce, settings }: ReplyInput): string =>
  introduce && settings.intro_enabled ? settings.intro_line.trim() : '';

export function costOf(usage: Anthropic.Usage, quality: BotSettings['quality']): Usage {
  const { price } = QUALITY[quality];
  const write = usage.cache_creation_input_tokens ?? 0;
  const read = usage.cache_read_input_tokens ?? 0;
  const costUsd =
    (usage.input_tokens * price.input + write * price.cacheWrite + read * price.cacheRead + usage.output_tokens * price.output) / 1e6;
  return { inputTokens: usage.input_tokens + write + read, cachedTokens: read, outputTokens: usage.output_tokens, costUsd };
}

function fromError(err: unknown): Decision {
  if (err instanceof Anthropic.APIConnectionError) return { action: 'retry', reason: 'no answer from Claude' };
  if (err instanceof Anthropic.APIError) {
    const label = `HTTP ${err.status ?? '?'} ${err.type ?? ''}`.trim();
    console.error(`[instagram] claude refused the request: ${label} ${err.requestID ?? ''}`);
    if (err.status === 402 || err.type === 'billing_error' || /credit balance/i.test(err.message)) {
      return { action: 'hand_off', code: 'system_error', reason: 'The bot is out of Claude credits.', alert: 'claude_credits' };
    }
    if (err.status === 401 || err.status === 403) {
      return { action: 'hand_off', code: 'system_error', reason: 'The bot\'s Claude key isn\'t working.', alert: 'claude_key' };
    }
    if (err.status === 408 || err.status === 429 || (err.status ?? 0) >= 500) return { action: 'retry', reason: label };
  } else {
    console.error('[instagram] claude call failed', err);
  }
  return { action: 'hand_off', code: 'system_error', reason: 'The bot hit a problem.' };
}

export async function decideReply(env: Env, input: ReplyInput): Promise<{ decision: Decision; usage: Usage | null }> {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    return {
      decision: { action: 'hand_off', code: 'system_error', reason: 'The bot\'s Claude key isn\'t set.', alert: 'claude_key' },
      usage: null,
    };
  }
  const { settings, knowledge } = input;
  const quality = QUALITY[settings.quality];
  const system = buildSystem(settings.voice_notes, knowledge);
  const greet = !introLine(input) && isNewConversation(input.chat);

  let message: Anthropic.Message;
  try {
    // No retry here: this runs in the 30 seconds Cloudflare allows after the
    // webhook's reply. The 10-minute sweep picks up what didn't make it.
    const client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 0 });
    message = await client.messages.create({
      model: quality.model,
      max_tokens: quality.maxTokens,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: [
        { type: 'text', text: system.stable, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: system.live },
      ],
      messages: [{ role: 'user', content: renderChat(input.chat, input.referral, greet) }],
    });
  } catch (err) {
    return { decision: fromError(err), usage: null };
  }
  return { decision: readDecision(message, input), usage: costOf(message.usage, settings.quality) };
}

function readDecision(message: Anthropic.Message, input: ReplyInput): Decision {
  const unusable = (why: string): Decision => {
    console.warn(`[instagram] unusable answer from claude: ${why}`);
    return { action: 'hand_off', code: 'system_error', reason: 'The bot couldn\'t finish an answer.' };
  };
  // Refused, cut off or malformed: never send part of an answer.
  if (message.stop_reason !== 'end_turn') return unusable(`stopped with ${message.stop_reason}`);

  let out: Record<string, unknown>;
  try {
    out = JSON.parse(message.content.map((b) => (b.type === 'text' ? b.text : '')).join(''));
  } catch {
    return unusable('not JSON');
  }
  const topic = HAND_OFF_TOPICS.find((t) => t === out?.topic) ?? 'other';
  const reason = typeof out?.reason === 'string' ? out.reason.trim().slice(0, 300) : '';

  if (out?.action === 'ignore') return { action: 'ignore' };
  if (out?.action === 'hand_off') return { action: 'hand_off', code: topic, reason };
  if (out?.action !== 'reply' || typeof out.reply !== 'string') return unusable('missing fields');

  const checked = checkReply(out.reply, input.knowledge);
  if (!checked.ok) return { action: 'hand_off', code: 'reply_check_failed', reason: checked.reason };
  const intro = introLine(input);
  const text = intro ? `${intro}\n\n${checked.text}` : checked.text;
  if (!splitForInstagram(text)) {
    return { action: 'hand_off', code: 'reply_check_failed', reason: 'The bot\'s reply was too long for Instagram.' };
  }
  return { action: 'reply', text };
}
