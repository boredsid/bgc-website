// GET /api/leaderboard/quizzes: quizzes an admin chose to make public. The
// database function leaves out every name a person typed, so nothing here has to.
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';

export interface PublicQuiz {
  id: string;
  name: string;
  theme: string | null;
  played_at: string;
  rounds: string[];
  people: number;
  /** `name` is null for people on their own and for teams that never chose one. */
  standings: Array<{ place: number; name: string | null; members: number; piece: number | null; colour: number; total: number; round_points: number[] }>;
}

export async function handleQuizLeaderboard(env: Env): Promise<Response> {
  const { data, error } = await getSupabase(env).rpc('quiz_public_results', { p_limit: 12 });
  if (error) {
    console.error('[quiz] public results failed', error.message);
    return jsonResponse({ error: 'The quiz results could not be loaded.' }, 500);
  }
  return jsonResponse({ quizzes: data as PublicQuiz[] });
}
