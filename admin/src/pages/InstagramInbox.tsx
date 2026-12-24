import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, MoreHorizontal, Send } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { InstagramHeader } from '@/components/InstagramNav';
import { FilterPills, StatusChip } from '@/components/fr';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import {
  adminName, displayName, formatUsd, instagramChatUrl, MODE_LABELS, reasonLabel, timeAgo, waitingFor,
  type InstagramMessage, type InstagramOverview, type InstagramThread,
} from '@/lib/instagram';
import { useRevalidate } from '@/lib/revalidate';
import { cn } from '@/lib/utils';

type View = 'needs' | 'drafts' | 'handled';
const API = '/api/admin/instagram';

const EMPTY: Record<View, string> = {
  needs: 'Nobody is waiting. Chats the bot leaves for a person show up here, and you’ll get an email.',
  drafts: 'No drafts to check. In Draft mode, the bot’s replies wait here for you to send.',
  handled: 'No recent chats.',
};

function BotStatus({ bot }: { bot: InstagramOverview }) {
  const { connection, today, mode } = bot;
  const problem =
    connection.status === 'needs_reconnect' ? 'Instagram needs reconnecting, so the bot has stopped replying.'
      : connection.status === 'not_connected' ? 'Instagram isn’t connected yet, so no replies can go out from here.'
        : mode !== 'off' && !bot.claude_ready ? 'The bot has no Claude key, so it can’t reply.'
          : mode !== 'off' && today.cost_usd >= today.budget_usd ? 'The bot has reached today’s spending limit. New chats come to you until midnight.'
            : null;
  return (
    <section aria-label="Bot status" className="fr-card px-4 py-3 space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[15px] text-[#3B362F]">
        <StatusChip tone={mode === 'live' ? 'confirmed' : mode === 'draft' ? 'pending' : 'draft'}>Bot: {MODE_LABELS[mode]}</StatusChip>
        {connection.status === 'connected' && <span>Connected as @{connection.username}</span>}
        <span>
          Today: {today.messages_in} in, {today.replies_sent} {today.replies_sent === 1 ? 'reply' : 'replies'}
          , {formatUsd(today.cost_usd)} of {formatUsd(today.budget_usd)}
        </span>
      </div>
      {problem && (
        <p className="text-[15px] text-[#991B1B]">
          {problem} <Link to="/people/instagram/settings" className="font-semibold underline underline-offset-2">Open Settings</Link>
        </p>
      )}
    </section>
  );
}

const KIND_NOTE = { media: 'Sent a photo, video, voice note or shared post', unsupported: 'Sent something Instagram can’t show here' };

function Bubble({ m }: { m: InstagramMessage }) {
  const theirs = m.from === 'customer';
  const who = theirs ? '' : m.from === 'bot' ? (m.sent_by ? `Bot, sent by ${adminName(m.sent_by)}` : 'Bot') : adminName(m.sent_by) || 'Teammate';
  const problem = m.status === 'failed' ? 'Not sent' : m.status === 'unclear' ? 'May not have been sent' : m.status === 'sending' ? 'Sending…' : '';
  const note = m.kind === 'media' || m.kind === 'unsupported' ? KIND_NOTE[m.kind] : null;
  return (
    <li className={cn('flex flex-col max-w-[85%] lg:max-w-[75%]', theirs ? 'self-start items-start' : 'self-end items-end')}>
      <div className={cn(
        'rounded-[14px] px-3 py-2 text-[15px] leading-snug whitespace-pre-wrap [overflow-wrap:anywhere]',
        theirs ? 'bg-[#F5EFE5] text-[#1A1A1A] rounded-bl-[4px]' : 'bg-[#E3EFEC] text-[#1A1A1A] rounded-br-[4px]',
        m.status === 'failed' && 'bg-[#FEE2E2]',
      )}>
        {note && <span className="italic text-[#5E574C]">{note}</span>}
        {note && m.text ? '\n' : ''}
        {m.text || (note ? null : <span className="italic text-[#5E574C]">Message removed</span>)}
      </div>
      <span className="text-[13px] text-[#5E574C] mt-0.5 px-1">
        {[who, timeAgo(m.sent_at)].filter(Boolean).join(' · ')}
        {problem && <span className="text-[#991B1B] font-semibold"> · {problem}</span>}
      </span>
    </li>
  );
}

function standing(t: InstagramThread): { label: string; tone: 'pending' | 'teal' | 'neutral' } {
  if (t.status === 'needs_human') return { label: reasonLabel(t.reason_code), tone: 'pending' };
  if (t.wrote_again) return { label: 'Wrote again', tone: 'pending' };
  if (t.draft) return { label: 'Draft ready', tone: 'pending' };
  if (t.status === 'human' && !t.paused_until) return { label: 'Bot paused here', tone: 'teal' };
  if (t.status === 'human' && Date.parse(t.paused_until!) > Date.now()) return { label: 'With a teammate', tone: 'teal' };
  const last = t.messages.at(-1);
  if (last && last.from !== 'customer') return { label: last.from === 'bot' ? 'Bot replied' : 'Teammate replied', tone: 'neutral' };
  return { label: t.handled_by ? `Handled by ${adminName(t.handled_by)}` : 'No reply sent', tone: 'neutral' };
}

function ThreadCard({ thread: t, onStale, onGone }: {
  thread: InstagramThread;
  onStale: () => void;
  onGone: (id: string) => void;
}) {
  const waiting = t.status === 'needs_human' || t.wrote_again;
  const [typed, setTyped] = useState<string | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const [earlier, setEarlier] = useState<InstagramMessage[] | null>(null);

  // A new draft replaces the old one, edits included: it answers a newer message.
  const draftId = t.draft?.id ?? null;
  const lastDraft = useRef(draftId);
  useEffect(() => {
    if (lastDraft.current !== draftId) setTyped(null);
    lastDraft.current = draftId;
  }, [draftId]);

  const text = typed ?? t.draft?.text ?? '';
  const status = standing(t);
  const since = t.needs_human_since ?? t.last_customer_at ?? t.updated_at;

  async function run(path: string, init: RequestInit, done: string) {
    setBusy(true);
    try {
      // A save also reloads the list (lib/revalidate).
      await fetchAdmin(`${API}/${path}`, init);
      setTyped(null); setReplyOpen(false); setEarlier(null);
      toast.success(done);
    } catch (err) {
      showApiError(err);
      // It may have changed under us, or half worked: show how it stands now.
      if (err instanceof ApiError && err.status !== 400) onStale();
    } finally {
      setBusy(false);
    }
  }
  const send = () => (t.draft
    ? run(`messages/${t.draft.id}/send`, { method: 'POST', body: JSON.stringify({ text }) }, 'Sent')
    : run(`threads/${t.id}/reply`, { method: 'POST', body: JSON.stringify({ text, seen: t.updated_at }) }, 'Sent. The bot stays out of this chat for now.'));
  const act = (action: string, done: string) =>
    run(`threads/${t.id}`, { method: 'PATCH', body: JSON.stringify({ action, seen: t.updated_at }) }, done);

  async function remove() {
    setAskDelete(false);
    setBusy(true);
    try {
      await fetchAdmin(`${API}/threads/${t.id}`, { method: 'DELETE' });
      toast.success('Chat deleted');
      onGone(t.id);
    } catch (err) {
      showApiError(err);
      setBusy(false);
    }
  }

  async function showEarlier() {
    try {
      setEarlier((await fetchAdmin<{ thread: InstagramThread }>(`${API}/threads/${t.id}`)).thread.messages);
    } catch (err) {
      showApiError(err);
    }
  }
  const shown = earlier ? [...earlier.filter((m) => !t.messages.some((x) => x.id === m.id)), ...t.messages] : t.messages;

  const boxOpen = Boolean(t.draft) || waiting || replyOpen;
  return (
    <article aria-label={`Chat with ${displayName(t)}`} className="fr-card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h2 className="sg text-[19px] font-bold leading-tight text-[#1A1A1A] [overflow-wrap:anywhere]">{displayName(t)}</h2>
          <p className="text-[14px] text-[#5E574C] mt-0.5">{waiting || t.draft ? waitingFor(since) : `Last wrote ${timeAgo(since)}`}</p>
        </div>
        <StatusChip tone={status.tone} className="shrink-0">{status.label}</StatusChip>
      </div>

      {t.status === 'needs_human' && t.reason && (
        <p className="text-[15px] text-[#3B362F]"><span className="font-semibold">Why:</span> {t.reason}</p>
      )}

      <ul className="flex flex-col gap-2">
        {t.has_more && !earlier && (
          <li className="self-center">
            <Button type="button" size="sm" variant="ghost" onClick={showEarlier}>Show earlier messages</Button>
          </li>
        )}
        {shown.map((m) => <Bubble key={m.id} m={m} />)}
        {!shown.length && <li className="text-[15px] text-[#5E574C]">The messages have been deleted.</li>}
      </ul>

      {boxOpen && t.can_reply && (
        <div className="space-y-2">
          <label htmlFor={`reply-${t.id}`} className="text-[14px] font-semibold text-[#1A1A1A]">
            {t.draft ? 'The bot’s draft. Edit it if you like.' : 'Your reply'}
          </label>
          <Textarea
            id={`reply-${t.id}`}
            value={text}
            onChange={(e) => setTyped(e.target.value)}
            rows={3}
            placeholder="Type a reply"
            className="bg-white border-[#CDBFA9]"
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant={waiting || t.draft ? 'decision' : 'default'} disabled={busy || !text.trim()} onClick={send}>
              <Send className="h-4 w-4" />
              {busy ? 'Working…' : 'Send'}
            </Button>
            {t.draft && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => run(`messages/${t.draft!.id}/discard`, { method: 'POST' }, 'Draft thrown away. Nothing was sent.')}>
                Don’t send
              </Button>
            )}
            {waiting && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => act('mark_handled', 'Marked as handled')}>
                Mark handled
              </Button>
            )}
          </div>
        </div>
      )}
      {boxOpen && !t.can_reply && (
        <p className="rounded-[10px] bg-[#FEF3C7] text-[#78350F] px-3 py-2 text-[15px]">
          It’s been over 24 hours, so reply from the Instagram app.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-[#F0E8DC] pt-3">
        {!boxOpen && t.can_reply && (
          <Button type="button" size="sm" variant="outline" onClick={() => setReplyOpen(true)}>Reply</Button>
        )}
        {boxOpen && !t.can_reply && waiting && (
          <Button type="button" size="sm" disabled={busy} onClick={() => act('mark_handled', 'Marked as handled')}>Mark handled</Button>
        )}
        {boxOpen && !t.can_reply && t.draft && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => run(`messages/${t.draft!.id}/discard`, { method: 'POST' }, 'Draft thrown away. Nothing was sent.')}>
            Throw away draft
          </Button>
        )}
        <Button asChild size="sm" variant="outline">
          <a href={instagramChatUrl(t)} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-4 w-4" />
            Open in Instagram
          </a>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon-sm" variant="ghost" disabled={busy} aria-label={`More for ${displayName(t)}`} className="ml-auto">
              <MoreHorizontal className="h-5 w-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {t.status !== 'bot' && (
              <DropdownMenuItem className="min-h-11" onSelect={() => act('hand_to_bot', 'The bot will answer their next message')}>
                Hand back to bot
              </DropdownMenuItem>
            )}
            {!(t.status === 'human' && !t.paused_until) && t.status !== 'needs_human' && (
              <DropdownMenuItem className="min-h-11" onSelect={() => act('pause', 'The bot stays out of this chat until you hand it back')}>
                Pause bot here
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="min-h-11" variant="destructive" onSelect={() => setAskDelete(true)}>
              Delete this chat
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ConfirmDialog
        open={askDelete}
        title={`Delete the chat with ${displayName(t)}?`}
        description="This deletes our saved copy for good. The chat stays in the Instagram app, and if they write again, their recent messages are read from there again."
        confirmLabel="Delete chat"
        cancelLabel="Keep"
        destructive
        onConfirm={remove}
        onCancel={() => setAskDelete(false)}
      />
    </article>
  );
}

export default function InstagramInbox() {
  const [view, setView] = useState<View>('needs');
  const [search, setSearch] = useState('');
  const [bot, setBot] = useState<InstagramOverview | null>(null);
  const [threads, setThreads] = useState<InstagramThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Only the newest request may fill the list. */
  const latest = useRef(0);

  const query = view === 'handled' && search.trim() ? `q=${encodeURIComponent(search.trim())}` : `view=${view}`;
  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const [overview, list] = await Promise.all([
        fetchAdmin<InstagramOverview>(`${API}/overview`),
        fetchAdmin<{ threads: InstagramThread[] }>(`${API}/threads?${query}`),
      ]);
      if (mine !== latest.current) return;
      setBot(overview); setThreads(list.threads); setError(null);
    } catch (err) {
      if (mine === latest.current) setError(err instanceof ApiError ? err.message : 'Couldn’t load the chats. Check your connection and try again.');
    }
  }, [query]);

  useEffect(() => {
    const wait = setTimeout(load, query.startsWith('q=') ? 300 : 0);
    // New DMs arrive while this is open.
    const poll = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30_000);
    return () => { clearTimeout(wait); clearInterval(poll); };
  }, [load, query]);
  useRevalidate(load);

  function changeView(next: View) {
    if (next === view) return;
    setThreads(null);
    setView(next);
  }

  return (
    <div className="space-y-5 max-w-[760px]">
      <InstagramHeader title="Instagram" subtitle="DMs to BGC’s Instagram, and what the bot did with them." />
      {bot && <BotStatus bot={bot} />}

      <FilterPills<View>
        ariaLabel="Which chats"
        value={view}
        onChange={changeView}
        options={[
          { value: 'needs', label: 'Needs you', count: bot?.counts.needs },
          { value: 'drafts', label: 'Drafts', count: bot?.counts.drafts },
          { value: 'handled', label: 'Handled' },
        ]}
      />
      {view === 'handled' && (
        <Input
          type="search"
          aria-label="Find a chat by Instagram name"
          placeholder="Find by Instagram name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-11 bg-white border-[#CDBFA9]"
        />
      )}

      {error && (
        <div role="alert" className="fr-card p-4 flex flex-wrap items-center justify-between gap-3 text-[#991B1B]">
          {error}
          <Button type="button" size="sm" variant="outline" onClick={load}>Try again</Button>
        </div>
      )}
      {!threads && !error && <div className="h-56 fr-card animate-pulse" />}
      {threads?.length === 0 && (
        <div className="fr-card p-8 text-center text-[#5E574C]">
          {query.startsWith('q=') ? 'No saved chat with that name.' : EMPTY[view]}
        </div>
      )}
      <div className="space-y-4">
        {threads?.map((t) => (
          <ThreadCard
            key={t.id}
            thread={t}
            onStale={load}
            onGone={(id) => setThreads((list) => list?.filter((x) => x.id !== id) ?? null)}
          />
        ))}
      </div>
    </div>
  );
}
