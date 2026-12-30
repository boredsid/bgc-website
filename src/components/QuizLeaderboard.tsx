import { useEffect, useState } from 'react';
import { formatEventDateLabel } from '../lib/event-date';
import { Disc } from '../lib/quiz-pieces';
import { scoreText } from '../lib/quiz-protocol';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL || 'https://api.boardgamecompany.in';

interface Standing { place: number; name: string | null; members: number; piece: number | null; colour: number; total: number }
interface PublicQuiz { id: string; name: string; theme: string | null; played_at: string; rounds: string[]; people: number; standings: Standing[] }

/** Only names teams chose are public, so everyone else is described, not named. */
const nameOf = (s: Standing) => s.name ?? (s.piece === null ? 'Solo player' : `Team of ${s.members}`);

/** Quiz nights an admin has chosen to show. Nothing at all when there aren't any. */
export default function QuizLeaderboard() {
  const [quizzes, setQuizzes] = useState<PublicQuiz[]>([]);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    // The tournaments above matter more, so a failure here just leaves this part out.
    fetch(`${WORKER_URL}/api/leaderboard/quizzes`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ quizzes: PublicQuiz[] }>) : null))
      .then((data) => setQuizzes(data?.quizzes ?? []))
      .catch(() => {});
  }, []);

  if (!quizzes.length) return null;
  return (
    <section aria-labelledby="quiz-nights" className="mt-16">
      <h2 id="quiz-nights" className="font-heading font-bold text-3xl sm:text-4xl text-[#1A1A1A]">Quiz nights</h2>
      <div className="grid gap-6 mt-6 md:grid-cols-2 items-start">
        {quizzes.map((q) => {
          const all = open === q.id;
          const shown = all ? q.standings : q.standings.slice(0, 5);
          return (
            <article key={q.id} className="card-brutal p-5 sm:p-7 hover:!transform-none" style={{ background: '#FFFFFF' }}>
              <h3 className="font-heading font-bold text-xl sm:text-2xl text-[#1A1A1A]">{q.name}</h3>
              <p className="text-sm text-[#1A1A1A]/70 mt-1">
                {[q.theme && q.theme !== q.name ? q.theme : null, formatEventDateLabel({ date: q.played_at, end_date: null, is_all_day: true }), `${q.people} ${q.people === 1 ? 'person' : 'people'}`].filter(Boolean).join(' · ')}
              </p>
              <ol className="mt-4">
                {shown.map((s, i) => (
                  <li key={i} className="flex items-center gap-3 py-2 border-b border-[#1A1A1A]/10 last:border-0">
                    <span className="font-heading font-bold w-6 text-[#1A1A1A]/70 tabular-nums">{s.place}</span>
                    <Disc team={{ name: s.name ?? '?', colour: s.colour, piece: s.piece ?? undefined }} size={30} />
                    <span className={`flex-1 min-w-0 truncate ${s.name ? 'font-semibold' : 'text-[#1A1A1A]/70'}`}>{nameOf(s)}</span>
                    <span className="font-heading font-bold tabular-nums">{scoreText(s.total)}</span>
                  </li>
                ))}
              </ol>
              {q.standings.length > 5 && (
                <button type="button" aria-expanded={all} className="mt-3 font-heading font-bold underline underline-offset-4 min-h-[44px]" onClick={() => setOpen(all ? null : q.id)}>
                  {all ? 'Show the top five' : `Show all ${q.standings.length}`}
                </button>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
