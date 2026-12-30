import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, MessageCircleQuestion, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DateStub, PageHeader, StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatEventDateLabel, formatEventTimeLabel } from '@/lib/eventDate';
import { quizStatus, whatsLeft, type QuizListItem } from '@/lib/quizzes';
import { useRevalidate } from '@/lib/revalidate';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function QuizzesList() {
  const [quizzes, setQuizzes] = useState<QuizListItem[] | null>(null);
  const navigate = useNavigate();

  const load = useCallback(() => {
    fetchAdmin<{ quizzes: QuizListItem[] }>('/api/admin/quizzes').then((r) => setQuizzes(r.quizzes)).catch((err) => { showApiError(err); setQuizzes((q) => q ?? []); });
  }, []);
  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  const now = Date.now();
  const next = (quizzes ?? [])
    .filter((q) => q.live_code || (q.event && Date.parse(q.event.ends_at ?? q.event.date) >= now))
    .sort((a, b) => Number(!!b.live_code) - Number(!!a.live_code) || Date.parse(a.event?.date ?? '') - Date.parse(b.event?.date ?? ''))[0];
  const rest = (quizzes ?? []).filter((q) => q !== next);

  return (
    <div className="space-y-5">
      <PageHeader
        room="Events" back={{ to: '/events', label: 'Events' }} title="Quizzes"
        subtitle="Write the rounds, practise, then run it live from your phone or laptop."
        actions={<Button asChild><Link to="/events/quizzes/new"><Plus className="h-4 w-4" />New quiz</Link></Button>}
      />

      {quizzes === null ? <div className="h-48 fr-card animate-pulse" /> : quizzes.length === 0 ? (
        <div className="fr-card p-8 text-center space-y-2">
          <MessageCircleQuestion className="h-8 w-8 mx-auto text-[#5E574C]" />
          <p className="text-[16px] font-semibold">No quizzes yet.</p>
          <p className="text-[15px] text-[#5E574C]">Start one now and put it on an event later.</p>
        </div>
      ) : (
        <>
          {next && (
            <section className={`${whatsLeft(next) || next.live_code ? 'fr-card-needs' : 'fr-card'} p-4 lg:px-5 flex flex-col sm:flex-row sm:items-center gap-4`}>
              <div className="flex items-center gap-4 flex-1 min-w-0">
                {next.event && <DateStub iso={next.event.date} dark />}
                <div className="min-w-0">
                  <h2 className="sg text-[21px] font-bold leading-snug">{next.event?.name ?? next.name}</h2>
                  {next.event && (
                    <p className="text-[15px] text-[#5E574C]">
                      {formatEventDateLabel({ ...next.event, end_date: null, is_all_day: false })}, {formatEventTimeLabel({ ...next.event, end_date: null, is_all_day: false })}
                      {next.event.is_online ? `. Online, on ${next.event.venue_name ?? 'a call'}` : next.event.venue_name ? `. ${next.event.venue_name}` : ''}
                    </p>
                  )}
                  <p className="text-[15px] text-[#5E574C]">{count(next.rounds, 'round')}, {count(next.questions, 'question')}, about {next.minutes} minutes</p>
                  {(next.live_code || whatsLeft(next)) && <p className="text-[15px] font-semibold text-[#9A3F05] mt-1">{next.live_code ? 'Being played right now' : whatsLeft(next)}</p>}
                </div>
              </div>
              <Button
                variant={next.live_code || whatsLeft(next) ? 'decision' : 'default'}
                onClick={() => navigate(next.live_code ? `/events/quizzes/${next.id}/live?room=${next.live_code}` : next.needs_round ? `/events/quizzes/${next.id}/rounds/${next.needs_round.id}` : `/events/quizzes/${next.id}`)}
              >
                {next.live_code ? 'Open host controls' : next.needs_round ? `Finish round ${next.needs_round.number}` : 'Open'}
              </Button>
            </section>
          )}

          {rest.length > 0 && (
            <div className="fr-card overflow-hidden">
              {rest.map((q) => {
                const status = quizStatus(q);
                return (
                  <Link key={q.id} to={`/events/quizzes/${q.id}`} className="fr-row fr-row-interactive">
                    <div className="flex-1 min-w-0">
                      <div className="text-[16px] font-semibold truncate">{q.name}</div>
                      <div className="text-[15px] text-[#5E574C] truncate">{q.event ? q.event.name : 'Not on an event yet'} · {count(q.rounds, 'round')}</div>
                    </div>
                    <StatusChip tone={status.tone}>{status.label}</StatusChip>
                    <ChevronRight className="h-4 w-4 text-[#5E574C] shrink-0" />
                  </Link>
                );
              })}
            </div>
          )}
          {next && (next.live_code || next.needs_round) && (
            <Link to={`/events/quizzes/${next.id}`} className="inline-block text-[15px] font-semibold underline underline-offset-4">Open the run sheet for {next.name}</Link>
          )}
        </>
      )}
    </div>
  );
}
