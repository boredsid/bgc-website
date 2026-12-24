import type { SupabaseClient } from '@supabase/supabase-js';

export interface BotSettings {
  mode: 'off' | 'draft' | 'live';
  voice_notes: string;
  intro_enabled: boolean;
  intro_line: string;
  reply_wait_seconds: number;
  human_pause_hours: number;
  max_replies_per_person_per_day: number;
  daily_budget_usd: number;
  retention_days: number;
  alert_emails: string[];
  quality: 'standard' | 'higher';
  version: number;
}

const COLUMNS =
  'mode, voice_notes, intro_enabled, intro_line, reply_wait_seconds, human_pause_hours, max_replies_per_person_per_day, daily_budget_usd, retention_days, alert_emails, quality, version';

export async function loadSettings(supabase: SupabaseClient): Promise<BotSettings> {
  const { data, error } = await supabase.from('instagram_bot_settings').select(COLUMNS).single();
  if (error || !data) throw new Error(`instagram settings: ${error?.message ?? 'missing'}`);
  return { ...(data as unknown as BotSettings), daily_budget_usd: Number((data as any).daily_budget_usd) };
}

/** Call one of migration 045's functions. Throws, so callers can't miss a failure. */
export async function rpc<T>(supabase: SupabaseClient, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(`${name}: ${error.message}`);
  return data as T;
}
