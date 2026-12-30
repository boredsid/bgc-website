import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, Copy, MonitorUp, MoreHorizontal, Smartphone, Undo2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { MODE_ICONS } from '@/components/quizzes/AddRoundDialog';
import { BigButton, Disc, Judge, Key, Marking, NextInLine, names, notYet, playingNow, ScoresDialog, SomeoneElse, type Send } from '@/components/quizzes/HostParts';
import { BoardPicker, HostPuzzle, SoundCard, TieCard, WagerForm, WallKey, WallProgress } from '@/components/quizzes/HostTeams';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { ApiError, fetchAdmin } from '@/lib/api';
import { useCountdown, useQuizRoom } from '@/lib/quizClient';
import { ANSWER_MODES, modesFor, placeName, scoreText, type HostView } from '@/lib/quizProtocol';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const API = ((import.meta.env.VITE_API_BASE as string | undefined) || location.origin).replace(/\/$/, '');

interface Pass { ticket: string; screen_url: string; play_url: string }

/** Host controls. One big button for what comes next, and everything else out of the way. */
export default function QuizLive() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const code = (params.get('room') ?? '').toUpperCase();
  const [pass, setPass] = useState<Pass | null>(null);

  const hello = useCallback(async () => {
    try {
      const p = await fetchAdmin<Pass>(`/api/admin/quizzes/rooms/${code}/ticket`, { method: 'POST' });
      setPass(p);
      return { type: 'host' as const, ticket: p.ticket };
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err; // offline: try again
    }
  }, [code]);
  const room = useQuizRoom(code.length === 4 ? { api: API, code, hello } : null, code);

  useEffect(() => { if (room.problem) toast.error(room.problem.message); }, [room.problem]);

  const back = `/events/quizzes/${id}`;
  if (code.length !== 4 || room.status === 'refused') {
    return (
      <Shell>
        <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
          <h1 className="sg text-[26px] font-bold">{room.refusal?.message ?? 'This quiz isn’t running.'}</h1>
          <Button asChild><Link to={back}>Back to the quiz</Link></Button>
        </div>
      </Shell>
    );
  }
  if (!room.view || room.view.role !== 'host' || !room.client) return <Shell><p className="flex-1 flex items-center justify-center text-[17px]" role="status">Opening host controls…</p></Shell>;
  return <Host view={room.view} pass={pass} offline={room.status !== 'open'} back={back} send={(action) => room.client!.send({ type: 'do', action })} countdown={<Countdown view={room.view} client={room.client} />} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="fixed inset-0 bg-[#FFF8F0] text-[#1A1A1A] flex flex-col" style={{ paddingTop: 'env(safe-area-inset-top)' }}>{children}</div>;
}

function Countdown({ view, client }: { view: HostView; client: Parameters<typeof useCountdown>[1] }) {
  const left = useCountdown(view, client);
  if (left === null) return null;
  return <span className="sg text-[18px] font-bold tabular-nums">{view.timer?.deadline === null ? `Paused at ${left} s` : left > 99 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : `${left} ${left === 1 ? 'second' : 'seconds'}`}</span>;
}

// ---------------------------------------------------------------------------

function Host({ view, pass, offline, back, send, countdown }: { view: HostView; pass: Pass | null; offline: boolean; back: string; send: Send; countdown: React.ReactNode }) {
  const navigate = useNavigate();
  const [scores, setScores] = useState(false);
  const [ending, setEnding] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const { phase, round, question, stage, primary, board } = view;
  const everyone = view.teams.reduce((n, t) => n + t.members.length, 0);
  useEffect(() => setPicked(null), [board?.left, phase]);
  const square = board?.columns.flatMap((c) => c.squares.map((s) => s && { ...s, label: `${c.name} for ${s.value}` })).find((s) => s?.id === picked) ?? null;
  const showSquare = () => { if (square) send({ type: 'pick', step: view.step, question: square.id }); };
  const judging = !notYet(view) && !!(view.buzz || view.turn);

  const next = () => { if (board) showSquare(); else if (primary && !primary.blocked) send({ type: 'next', step: view.step }); };
  useShortcuts({ ' ': next, r: () => judging && send({ type: 'right', step: view.step }), w: () => judging && send({ type: 'wrong', step: view.step }), z: () => view.undo && send({ type: 'undo' }), s: () => view.sound && send({ type: 'sound', play: !view.sound.playing }) }, !scores && !ending);

  function openScreen() {
    if (pass) window.open(pass.screen_url, 'bgc-big-screen', 'popup,width=1280,height=720');
  }
  async function copy(text: string | undefined, what: string) {
    if (!text) return;
    try { await navigator.clipboard.writeText(text); toast.success(`${what} copied`); } catch { toast.error('Could not copy. Long-press the button to share it instead.'); }
  }

  return (
    <Shell>
      {offline && <p className="bg-[#1A1A1A] text-[#FFF8F0] text-center text-[15px] font-semibold py-2" role="status">Connection lost. Getting you back in…</p>}
      <header className="bg-white border-b border-[#E8DECF] px-3 lg:px-5 py-2.5 flex items-center gap-2.5">
        <Button variant="ghost" size="icon" aria-label="Leave host controls" onClick={() => navigate(back)}><ArrowLeft /></Button>
        <div className="flex-1 min-w-0">
          <h1 className="sg text-[18px] lg:text-[20px] font-bold leading-tight truncate">{round && phase !== 'finished' ? round.label : view.quiz.name}</h1>
          <p className="text-[14px] text-[#5E574C] truncate">
            {[view.practice ? 'Practice' : round && phase !== 'finished' ? `Round ${round.number}` : null, board ? `${board.left} ${board.left === 1 ? 'clue' : 'clues'} left` : view.tie ? 'Tie-break' : question ? question.square ?? `${round!.type === 'wall' ? 'Wall' : 'Question'} ${question.number} of ${question.total}` : view.practice ? null : `Code ${view.code}`].filter(Boolean).join(' · ')}
          </p>
        </div>
        <button type="button" onClick={() => setScores(true)} className="min-h-[44px] rounded-[10px] bg-[#E3EFEC] text-[#1F5048] px-3 inline-flex items-center gap-1.5 text-[15px] font-semibold cursor-pointer">
          <Smartphone className="h-4 w-4" />{view.people}<span className="hidden sm:inline">{everyone === view.people ? ' in' : ` of ${everyone} in`}</span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="More"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[270px]">
            <DropdownMenuItem onClick={openScreen}><MonitorUp />Open the big screen here</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void copy(pass?.screen_url, 'Big-screen link')}><Copy />Copy the big-screen link</DropdownMenuItem>
            {!view.practice && <DropdownMenuItem onClick={() => void copy(pass?.play_url, 'Join link')}><Copy />Copy the join link</DropdownMenuItem>}
            {(phase === 'round_intro' || phase === 'question' || phase === 'board') && round && !view.tie && modesFor(round.type).length > 1 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>How this round is answered</DropdownMenuLabel>
                {ANSWER_MODES.map((m) => {
                  const Icon = MODE_ICONS[m.key];
                  return <DropdownMenuItem key={m.key} disabled={round.mode === m.key} onClick={() => send({ type: 'mode', mode: m.key })}><Icon />{m.label}{round.mode === m.key && <Check className="ml-auto" />}</DropdownMenuItem>;
                })}
              </>
            )}
            <DropdownMenuSeparator />
            {question && <DropdownMenuItem onClick={() => send({ type: 'skip', step: view.step })}>Skip this question</DropdownMenuItem>}
            {board && <DropdownMenuItem onClick={() => send({ type: 'end_round', step: view.step })}>End this round here</DropdownMenuItem>}
            {phase !== 'lobby' && phase !== 'finished' && <DropdownMenuItem onClick={() => setEnding(true)}>End the quiz now</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <div className="flex-1 min-h-0 lg:grid lg:grid-cols-[250px_1fr_320px]">
        <aside className="hidden lg:flex flex-col gap-1 bg-[#F5EFE5] border-r border-[#E8DECF] p-4 overflow-y-auto">
          <h2 className="text-[15px] font-semibold text-[#5E574C] px-2 pb-1">Run sheet</h2>
          {view.run_sheet.map((r, i) => {
            const at = round && phase !== 'lobby' ? round.number - 1 : -1;
            const done = i < at || phase === 'finished' || (i === at && phase === 'scores');
            return (
              <div key={i} className={cn('flex items-center gap-3 rounded-[10px] px-2.5 py-2', i === at && !done && 'bg-white ring-1 ring-[#CDBFA9]')}>
                <span className="sg w-4 text-[17px] font-bold text-[#5E574C]">{i + 1}</span>
                <span className="flex-1 min-w-0"><span className="block text-[15px] font-semibold truncate">{r.label}</span><span className="block text-[14px] text-[#5E574C]">{i === at && question && !view.tie ? `${r.type === 'clue_board' ? 'Clue' : r.type === 'wall' ? 'Wall' : 'Question'} ${question.number} of ${r.questions}` : items(r)}</span></span>
                {done && <Check className="h-4 w-4 text-[#2B6B61]" strokeWidth={3} aria-label="Done" />}
              </div>
            );
          })}
          <div className="fr-card-needs p-3.5 mt-auto text-[14px] leading-snug space-y-1.5">
            <p className="text-[15px] font-semibold">Share the right window</p>
            <p>On a call, share the one called <b>BGC big screen</b>. This one shows the answers.</p>
          </div>
        </aside>

        <div className="h-full flex flex-col min-h-0">
          <main className="flex-1 min-h-0 overflow-y-auto px-4 lg:px-7 py-4 lg:py-6">
            <div className="max-w-[720px] mx-auto space-y-3.5">
              <Now view={view} send={send} countdown={countdown} openScreen={openScreen} openScores={() => setScores(true)} picked={picked} onPick={setPicked} />
            </div>
          </main>
          <footer className="bg-white border-t border-[#E8DECF] px-4 lg:px-7 pt-3" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
            <div className="max-w-[720px] mx-auto space-y-2.5">
              {primary && (
                <>
                  <BigButton tone="go" disabled={!!primary.blocked} onClick={next}>{primary.label}<Key>Space</Key></BigButton>
                  {primary.blocked && <p className="text-center text-[15px] font-semibold text-[#9A3F05]" role="status">{primary.blocked}</p>}
                </>
              )}
              {board && <BigButton tone="go" disabled={!square} onClick={showSquare}>{square ? `Show ${square.label}` : 'Tap a clue above'}<Key>Space</Key></BigButton>}
              {question && (round!.mode !== 'phones' || view.wager !== null) && (stage === 'open' || stage === 'buzzed') && view.part !== 'pounce' && (
                <Button variant="outline" className="w-full min-h-[50px]" onClick={() => send({ type: 'nobody', step: view.step })}>Nobody got it, show the answer</Button>
              )}
              <div className="flex justify-between gap-2">
                <Button variant="outline" className="min-w-0 shrink" disabled={!view.undo} onClick={() => send({ type: 'undo' })}>
                  <Undo2 /><span className="truncate">{view.undo ? <>Undo<span className="font-normal"> · {view.undo}</span></> : 'Undo'}</span>{view.undo && <Key>Z</Key>}
                </Button>
                <Button variant="outline" onClick={() => setScores(true)}>Fix scores</Button>
              </div>
            </div>
          </footer>
        </div>

        <aside className="hidden lg:flex flex-col gap-4 border-l border-[#E8DECF] p-4 overflow-y-auto">
          <div className="space-y-2">
            <div className="flex items-center justify-between"><h2 className="text-[15px] font-semibold text-[#5E574C]">On the big screen</h2><button type="button" className="text-[15px] font-semibold underline underline-offset-4 cursor-pointer" onClick={openScreen}>Open it</button></div>
            {pass && <iframe title="Big screen preview" src={pass.screen_url} className="w-full aspect-video rounded-[10px] border border-[#CDBFA9] pointer-events-none" tabIndex={-1} />}
          </div>
          <div>
            <h2 className="text-[15px] font-semibold text-[#5E574C] mb-1">Scores</h2>
            {view.teams.slice(0, 14).map((t) => (
              <div key={t.id} className="flex items-center gap-2.5 h-[42px] border-b border-[#F0E8DC] text-[15px]">
                <span className="w-5 text-[#5E574C] tabular-nums">{t.place}</span><Disc team={t} size={26} /><span className={cn('flex-1 truncate', !t.online && 'text-[#5E574C]')}>{t.name}{!t.online && ' · dropped off'}</span><b className="sg text-[17px] tabular-nums">{scoreText(t.score)}</b>
              </div>
            ))}
            {view.teams.length > 14 && <button type="button" className="mt-2 text-[15px] font-semibold underline underline-offset-4 cursor-pointer" onClick={() => setScores(true)}>All {view.teams.length}</button>}
          </div>
        </aside>
      </div>

      <ScoresDialog open={scores} view={view} send={send} onClose={() => setScores(false)} />
      <ConfirmDialog open={ending} title="End the quiz now?" description="The winners go up on the big screen with the scores as they stand. You can undo it." confirmLabel="End the quiz" cancelLabel="Keep playing"
        onConfirm={() => { setEnding(false); send({ type: 'end' }); }} onCancel={() => setEnding(false)} />
    </Shell>
  );
}

const items = (r: HostView['run_sheet'][number]) => `${r.questions} ${r.type === 'wall' ? (r.questions === 1 ? 'wall' : 'walls') : r.type === 'clue_board' ? (r.questions === 1 ? 'clue' : 'clues') : r.questions === 1 ? 'question' : 'questions'}`;

/** What the host needs to read or decide at this moment. */
function Now({ view, send, countdown, openScreen, openScores, picked, onPick }: { view: HostView; send: Send; countdown: React.ReactNode; openScreen: () => void; openScores: () => void; picked: string | null; onPick: (id: string) => void }) {
  const { phase, round, question, answer, stage } = view;

  if (phase === 'lobby') {
    const first = view.run_sheet[0];
    const teams = view.teams.filter((t) => t.piece !== null);
    const alone = view.teams.filter((t) => t.piece === null);
    return (
      <>
        <h2 className="sg text-[27px] font-bold leading-tight">{view.teams.length ? 'Ready when you are' : 'Waiting for people'}</h2>
        {!view.practice && (
          <div className="fr-card p-4 text-center space-y-1">
            <p className="text-[15px] text-[#5E574C]">People join at boardgamecompany.in/play with</p>
            <p className="sg text-[46px] font-bold tracking-[.08em] leading-none">{view.code}</p>
          </div>
        )}
        <Button variant="outline" className="w-full min-h-[50px]" onClick={openScreen}><MonitorUp />Open the big screen</Button>
        <div className="fr-card p-4">
          <p className="sg text-[20px] font-bold" role="status">{!view.teams.length ? 'Nobody in yet' : `${view.people} ${view.people === 1 ? 'person' : 'people'} in${teams.length ? `, ${teams.length} ${teams.length === 1 ? 'team' : 'teams'}` : ''}`}</p>
          {teams.map((t) => <div key={t.id} className="flex items-center gap-3 mt-2.5"><Disc team={t} size={30} /><div className="min-w-0"><p className="text-[16px] font-semibold truncate">{t.name}</p><p className="text-[14px] text-[#5E574C] truncate">{t.members.map((m) => m.name).join(', ')}</p></div></div>)}
          {alone.length > 0 && <div className={cn('flex flex-wrap gap-x-4 gap-y-2', teams.length ? 'mt-4' : 'mt-2.5')}>{alone.map((t) => <span key={t.id} className={cn('inline-flex items-center gap-1.5 text-[15px]', !t.online && 'text-[#5E574C]')}><Disc team={t} size={26} />{t.name}</span>)}</div>}
          <p className="text-[15px] text-[#5E574C] mt-3">Friends make a team by joining each other on their phones. You can move people too: tap <button type="button" className="font-semibold underline underline-offset-4 cursor-pointer" onClick={openScores}>People and scores</button>.</p>
        </div>
        {first && <div className="fr-card p-4"><p className="text-[15px] font-semibold text-[#5E574C]">First up</p><p className="sg text-[20px] font-bold">{first.label}</p><p className="text-[15px] text-[#5E574C]">{items(first)}</p></div>}
        <label className="flex items-center justify-between gap-4 py-1">
          <span><span className="block text-[16px] font-semibold">Let latecomers join</span><span className="block text-[15px] text-[#5E574C]">They start on 0</span></span>
          <Switch checked={view.latecomers} onCheckedChange={(on) => send({ type: 'latecomers', on })} aria-label="Let latecomers join" />
        </label>
      </>
    );
  }

  if (phase === 'round_intro' && round) {
    const mode = ANSWER_MODES.find((m) => m.key === round.mode)!;
    const Icon = MODE_ICONS[round.mode];
    return (
      <>
        <p className="text-[16px] text-[#5E574C]">Round {round.number} of {round.total}</p>
        <h2 className="sg text-[32px] font-bold leading-tight">{round.label}</h2>
        <div className="fr-card p-4 flex items-center gap-3"><Icon className="h-6 w-6" /><div><p className="text-[16px] font-semibold">{round.type === 'pounce' ? 'Phones first, then out loud' : mode.label}</p><p className="text-[15px] text-[#5E574C]">{round.type === 'pounce' ? 'Secret pounces, then it goes round' : mode.hint}. {['clue_board', 'link', 'sequence', 'wall'].includes(round.type) ? `Worth up to ${round.points_right} points` : `${round.points_right} points ${round.type === 'nearest' ? 'to the closest' : 'each'}`}{round.points_wrong ? `, ${round.points_wrong} off ${round.type === 'pounce' ? 'for a wrong pounce' : 'if wrong'}` : ''}.</p></div></div>
        {view.coming_up && <Upcoming text={view.coming_up} label="First question" />}
      </>
    );
  }

  if (phase === 'scores' || phase === 'finished') {
    return (
      <>
        <h2 className="sg text-[27px] font-bold leading-tight">{phase === 'finished' ? 'That’s the quiz' : `After round ${round?.number}`}</h2>
        {phase === 'finished' && (
          <p className="text-[16px]" role="status">
            {view.practice ? 'This was a practice, so nothing was saved.' : view.saved ? 'Scores saved. You’ll find them on the quiz’s page.' : view.saved === false ? 'The scores couldn’t be saved yet. We’ll keep trying, and you can close this page.' : 'Saving the scores…'}
          </p>
        )}
        {phase === 'scores' && <TieCard view={view} send={send} />}
        <div className="fr-card overflow-hidden">
          {view.teams.slice(0, 10).map((t) => <div key={t.id} className="fr-row"><span className="w-9 text-[15px] text-[#5E574C]">{placeName(t.place)}</span><Disc team={t} /><span className="flex-1 truncate text-[16px] font-semibold">{t.name}</span><b className="sg text-[20px] tabular-nums">{scoreText(t.score)}</b></div>)}
        </div>
        {view.coming_up && <Upcoming text={view.coming_up} label="Next" />}
      </>
    );
  }

  if (phase === 'board') return <BoardPicker view={view} send={send} picked={picked} onPick={onPick} />;
  if (!question || !answer) return null;
  // The clue stays off this page too, so it can't be read out before the bet.
  if (stage === 'wager') return <WagerForm view={view} send={send} />;
  const players = playingNow(view);
  const waiting = players.filter((t) => !view.locked.includes(t.id));
  const type = round!.type;
  return (
    <>
      {question.image_url && <img src={question.image_url} alt="Picture for this question" className="max-h-[110px] lg:max-h-[180px] rounded-[12px] border border-[#E8DECF]" />}
      {type === 'missing_vowels' && question.prompt && <p className="text-[16px] text-[#5E574C]">From: {question.prompt}</p>}
      {type !== 'missing_vowels' && question.prompt && <p className="text-[19px] lg:text-[26px] lg:leading-[1.25] font-semibold leading-snug break-words">{question.prompt}</p>}
      {question.options && stage !== 'checking' && stage !== 'revealed' && <ol className="text-[16px] grid sm:grid-cols-2 gap-x-6 gap-y-0.5">{question.options.map((o, i) => <li key={i} className="break-words"><b className="sg">{'ABCDEF'[i]}</b> {o}</li>)}</ol>}
      {(stage === 'reading' || stage === 'open' || stage === 'buzzed') && <HostPuzzle view={view} />}
      {answer.groups ? stage !== 'checking' && <WallKey groups={answer.groups} /> : <div className="rounded-[12px] bg-[#1F5048] text-white px-4 py-3">
        <p className="text-[15px] text-[#CFE3DE]">{stage === 'revealed' ? 'On the big screen now' : 'Only you can see this'}</p>
        <p className="sg text-[24px] font-bold leading-tight break-words">{answer.text}{type === 'nearest' && question.unit ? ` ${question.unit}` : ''}</p>
        {answer.accept.length > 0 && <p className="text-[15px] text-[#CFE3DE]">Also accept: {answer.accept.join(', ')}</p>}
        {answer.note && <p className="text-[15px] mt-1.5">{answer.note}</p>}
      </div>}
      {answer.groups && answer.note && <p className="text-[16px]">{answer.note}</p>}
      {stage !== 'revealed' && <SoundCard view={view} send={send} />}

      {stage === 'reading' && (
        <p className="text-[16px] text-[#5E574C]">
          {type === 'missing_vowels' ? 'Nobody can see the letters yet. The buzzers open as they appear.'
            : question.clues ? `Nobody can see a clue yet. The first is worth ${question.ladder?.[0]} points.`
              : type === 'wall' ? 'Nobody can see the tiles yet. The clock starts when they appear.'
              : type === 'pounce' ? `Read it out. It goes to ${view.turn ? names(view, [view.turn.team]) : 'the next side'} first. Everyone else can pounce once you open it.`
              : question.uncover ? `The picture is covered. It starts at ${question.uncover.from} points, and a tile comes off every three seconds.`
              : `Read it out. ${round!.mode === 'buzz' ? 'Buzzers' : 'Answers'} stay shut until you open them.`}
        </p>
      )}
      {view.part === 'pounce' && stage === 'open' && (
        <section className="fr-card p-4 space-y-3">
          <div className="flex items-baseline justify-between gap-3"><p className="sg text-[20px] font-bold" role="status">{view.pounced.length ? `${view.pounced.length} pounced` : 'Nobody has pounced yet'}</p>{countdown}</div>
          {view.pounced.length > 0 && <p className="text-[15px] text-[#5E574C]">{names(view, view.pounced)}</p>}
          {view.turn && <p className="text-[15px]">Then it goes to <b>{names(view, [view.turn.team])}</b>, out loud.</p>}
        </section>
      )}
      {round!.mode === 'phones' && stage === 'open' && (
        <section className="fr-card p-4 space-y-3">
          <div className="flex items-baseline justify-between gap-3"><p className="sg text-[20px] font-bold" role="status">{view.part === 'wall' ? `${view.walls?.filter((w) => w.done).length ?? 0} of ${players.length} done` : `${view.locked.length} of ${players.length} in`}</p>{countdown}</div>
          {view.walls && <WallProgress view={view} />}
          {!view.walls && waiting.length > 0 && waiting.length <= 12 && <p className="text-[15px] text-[#5E574C]">Waiting for {names(view, waiting.map((t) => t.id))}</p>}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => send({ type: 'time', seconds: 15 })}>+15 seconds</Button>
            <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => send({ type: view.timer?.deadline === null ? 'resume' : 'pause' })}>{view.timer?.deadline === null ? 'Carry on' : 'Pause'}</Button>
          </div>
        </section>
      )}
      {round!.mode === 'buzz' && stage === 'open' && <div className="fr-card p-4"><p className="sg text-[20px] font-bold" role="status">Waiting for a buzz</p><p className="text-[15px] text-[#5E574C]">{question.uncover ? 'Tiles are coming off. A buzz stops them.' : 'Whoever’s first shows up here.'}</p></div>}
      <Judge view={view} send={send} />
      <NextInLine view={view} />
      <SomeoneElse view={view} send={send} />
      <Marking view={view} send={send} />
      {stage === 'revealed' && (round!.mode !== 'phones' || view.wager !== null || type === 'wall') && (
        <p className="text-[17px] font-semibold" role="status">{view.reveal?.scored.some((s) => s.points > 0) ? `${names(view, view.reveal.scored.filter((s) => s.points > 0).map((s) => s.team))} got it` : 'Nobody got it'}</p>
      )}
      <TieCard view={view} send={send} />
      {view.coming_up && (stage === 'revealed' || stage === 'open') && <Upcoming text={view.coming_up} label="After this" />}
    </>
  );
}

const Upcoming = ({ label, text }: { label: string; text: string }) => (
  <div className="fr-card p-4"><p className="text-[15px] font-semibold text-[#5E574C]">{label}</p><p className="text-[16px] break-words">{text || 'A picture question'}</p></div>
);

/** Laptop keys. Ignored while typing or when a button already has the focus. */
function useShortcuts(keys: Record<string, () => unknown>, on: boolean): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (!on) return;
    const press = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [role="menu"], [role="dialog"]')) return;
      if (e.key === ' ' && target.closest('button, a')) return;
      const run = latest.current[e.key.toLowerCase()];
      if (run) { e.preventDefault(); run(); }
    };
    document.addEventListener('keydown', press);
    return () => document.removeEventListener('keydown', press);
  }, [on]);
}
