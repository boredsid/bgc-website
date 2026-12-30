// One live quiz: a Durable Object per join code. It holds the only true copy of
// the quiz while it's being played, takes one message at a time, and sends each
// phone, screen and host their own view whenever something changes.
//
// The rules are in engine.ts and what each surface may see is in views.ts. This
// file is only connections, timers and saving.

import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import {
  buzz, createRoom, hostAction, join, joinSide, labelOf, leaveTeam, nameTeam, nextWake, questionOf, results, statsOf, submit, tap, tick, upgradeRoom,
  type Player, type RoomState,
} from './engine';
import type { ClientMessage, QuizContent, RefusalReason, RoomView, ServerMessage } from './protocol';
import { frame, hostView, playerView, screenView, type Frame } from './views';

const HOUR = 3_600_000;
/** Names and answers are wiped this long after a quiz ends. The scores are already saved. */
const KEEP_FINISHED_MS = 7 * 24 * HOUR;
/** A quiz nobody has touched for this long was abandoned. */
const KEEP_IDLE_MS = 36 * HOUR;
const KEEP_PRACTICE_MS = 12 * HOUR;
const TICKET_MS = 60_000;
const RETRY_SAVE_MS = 60_000;
const MAX_MESSAGE = 4000;
const MAX_SOCKETS = 700;

const REFUSALS: Record<RefusalReason, string> = {
  no_quiz: "There's no quiz with that code right now. Check the four letters on the big screen.",
  closed: 'The host has closed the doors for this quiz.',
  full: 'This quiz is full.',
  removed: 'The host has taken you out of this quiz.',
  bad_name: 'Type your name to join.',
  not_allowed: 'This link has expired. Open it again from Admin.',
  ended: 'This quiz has finished.',
};

interface Saved {
  state: RoomState;
  /** Null for a practice run. */
  session_id: string | null;
  screen_key: string;
  touched_at: number;
  finished_at: number | null;
  /** Null until it's finished, then whether the scores reached the database. */
  scores_saved: boolean | null;
}

/** Kept with each connection, so it survives the room going to sleep. */
interface Seat {
  role: 'new' | 'host' | 'screen' | 'player';
  player?: string;
  /** Looking at who there is to join. Only then is the list sent, since it changes with every arrival. */
  browsing?: boolean;
  /** Quickest round trip seen, in ms. */
  rtt?: number;
}

export type CreateResult = { ok: true } | { ok: false; reason: 'busy' };

export class QuizRoom extends DurableObject<Env> {
  private saved: Saved | null = null;
  private content: QuizContent | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private alarmAt: number | null = null;
  private lastSent = new WeakMap<WebSocket, string>();
  private budget = new WeakMap<WebSocket, { tokens: number; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keeps idle phones connected without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.saved = (await ctx.storage.get<Saved>('room')) ?? null;
      this.content = (await ctx.storage.get<QuizContent>('content')) ?? null;
      this.alarmAt = await ctx.storage.getAlarm();
      if (this.saved && this.content) {
        upgradeRoom(this.saved.state, this.content);
        this.arm();
      }
    });
  }

  // -------------------------------------------------------------------------
  // Called by the Worker, after its own sign-in checks
  // -------------------------------------------------------------------------

  async create(content: QuizContent, o: { kind: 'live' | 'practice'; code: string; session_id: string | null }): Promise<CreateResult> {
    if (this.saved) return { ok: false, reason: 'busy' };
    this.content = content;
    this.saved = {
      state: createRoom(content, { kind: o.kind, code: o.code, seed: Date.now() | 0 }),
      session_id: o.session_id, screen_key: randomKey(), touched_at: Date.now(), finished_at: null, scores_saved: null,
    };
    await this.ctx.storage.put('content', content);
    await this.save();
    this.arm();
    return { ok: true };
  }

  /** What Admin needs to know to offer "carry on" or "start". */
  async status(): Promise<{ quiz_id: string; kind: 'live' | 'practice'; finished: boolean; people: number } | null> {
    if (!this.saved || !this.content) return null;
    const { state } = this.saved;
    return { quiz_id: this.content.id, kind: state.kind, finished: state.phase === 'finished', people: state.players.filter((p) => !p.bot).length };
  }

  /** A one-use pass that turns a connection into the host. */
  async ticket(): Promise<{ ticket: string; screen_key: string } | null> {
    if (!this.saved) return null;
    const now = Date.now();
    const tickets = Object.fromEntries(Object.entries((await this.ctx.storage.get<Record<string, number>>('tickets')) ?? {}).filter(([, until]) => until > now));
    const ticket = randomKey();
    tickets[ticket] = now + TICKET_MS;
    await this.ctx.storage.put('tickets', tickets);
    return { ticket, screen_key: this.saved.screen_key };
  }

  /** Clears the room at once, e.g. when starting it failed halfway. */
  async discard(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) this.refuse(ws, 'ended');
    await this.wipe();
  }

  // -------------------------------------------------------------------------
  // Connections
  // -------------------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: 'new' } satisfies Seat);
    if (!this.saved) this.refuse(server, 'no_quiz');
    else if (this.ctx.getWebSockets().length > MAX_SOCKETS) this.refuse(server, 'full');
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE || !this.allow(ws)) return;
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (!this.saved || !this.content) return this.refuse(ws, 'no_quiz');
    try {
      await this.receive(ws, message, Date.now());
    } catch (err) {
      console.error('[quiz] message failed', (message as { type?: unknown }).type, err);
      this.send(ws, { type: 'problem', message: 'Something went wrong. Try again.' });
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ }
    if (this.seat(ws).role === 'player') this.broadcast(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    if (this.seat(ws).role === 'player') this.broadcast(ws);
  }

  private async receive(ws: WebSocket, message: ClientMessage, now: number): Promise<void> {
    const saved = this.saved!;
    const content = this.content!;
    const { state } = saved;
    const seat = this.seat(ws);

    switch (message.type) {
      case 'ping': {
        const trip = typeof message.echo === 'number' ? now - message.echo : NaN;
        if (trip >= 0 && trip < 5000 && trip < (seat.rtt ?? Infinity)) ws.serializeAttachment({ ...seat, rtt: trip } satisfies Seat);
        return this.send(ws, { type: 'pong', t: Number(message.t) || 0, now });
      }

      case 'screen':
        if (!sameKey(message.key, saved.screen_key)) return this.refuse(ws, 'not_allowed');
        return this.seatAt(ws, { ...seat, role: 'screen' });

      case 'host': {
        const tickets = (await this.ctx.storage.get<Record<string, number>>('tickets')) ?? {};
        const until = typeof message.ticket === 'string' && Object.hasOwn(tickets, message.ticket) ? tickets[message.ticket] : 0;
        if (until <= now) return this.refuse(ws, 'not_allowed');
        delete tickets[message.ticket];
        await this.ctx.storage.put('tickets', tickets);
        return this.seatAt(ws, { ...seat, role: 'host' });
      }

      case 'join': {
        if (typeof message.token !== 'string' || !/^[\w-]{16,64}$/.test(message.token)) return this.refuse(ws, 'bad_name');
        const before = state.players.length;
        const joined = join(state, message.token, message.name);
        if ('refused' in joined) return this.refuse(ws, joined.refused);
        if (state.players.length !== before) await this.save();
        this.seatAt(ws, { ...seat, role: 'player', player: joined.player.id });
        return this.broadcast();
      }

      case 'browse':
        if (seat.role === 'player') this.seatAt(ws, { ...seat, browsing: message.on === true });
        return;

      case 'team':
      case 'leave_team':
      case 'name_team': {
        const player = this.player(seat);
        if (!player) return;
        const outcome = message.type === 'team' ? joinSide(state, player, message.team)
          : message.type === 'name_team' ? nameTeam(state, player, message.name) : leaveTeam(state, player);
        if (!outcome.ok) return this.send(ws, { type: 'problem', message: outcome.message });
        return this.changed();
      }

      case 'do': {
        if (seat.role !== 'host' || !message.action || typeof message.action !== 'object') return;
        const phase = state.phase;
        const outcome = hostAction(state, content, message.action, now);
        if (!outcome.ok) return this.send(ws, { type: 'problem', message: outcome.message });
        if (state.phase !== phase) {
          saved.finished_at = state.phase === 'finished' ? now : null;
          saved.scores_saved = null;
        }
        await this.changed();
        this.dropRemoved();
        if (state.phase === 'finished' && phase !== 'finished') await this.saveScores();
        return;
      }

      case 'tap': {
        const player = this.player(seat);
        if (!player || typeof message.question !== 'string') return;
        const outcome = tap(state, content, player, message.question, message.tile);
        if (outcome === 'changed') return this.changed();
        // A tap that found nothing only matters to their own side.
        if (outcome === 'nothing') this.lastSent.delete(ws);
        return this.tellSide(player.team, now);
      }

      case 'draft':
      case 'lock':
      case 'buzz': {
        const player = this.player(seat);
        if (!player || typeof message.question !== 'string') return;
        if (message.type === 'buzz') {
          const slowest = Math.min(1500, (seat.rtt ?? 150) + 100);
          if (buzz(state, content, player, message.question, Number(message.at), slowest, now)) await this.changed();
          return;
        }
        const taken = submit(state, content, player, message.question, message, message.type === 'lock', now);
        // Too late, or already locked: show them what the room has instead.
        if (!taken) this.lastSent.delete(ws);
        if (taken && message.type === 'lock') return this.changed();
        // Someone still typing changes nothing for anyone outside the team.
        return this.tellSide(player.team, now);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Telling everyone
  // -------------------------------------------------------------------------

  private tellSide(side: string, now: number): void {
    const f = frame(this.saved!.state, this.content!);
    for (const ws of this.ctx.getWebSockets()) if (this.player(this.seat(ws))?.team === side) this.sendView(ws, f, now);
  }

  private async changed(): Promise<void> {
    this.saved!.touched_at = Date.now();
    await this.save();
    this.arm();
    this.broadcast();
  }

  private broadcast(leaving?: WebSocket): void {
    if (!this.saved || !this.content) return;
    const f = frame(this.saved.state, this.content);
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) if (ws !== leaving) this.sendView(ws, f, now, leaving);
  }

  private sendView(ws: WebSocket, f: Frame, now: number, leaving?: WebSocket): void {
    const seat = this.seat(ws);
    let view: RoomView;
    if (seat.role === 'screen') view = screenView(f);
    else if (seat.role === 'host') view = hostView(f, this.online(leaving), this.saved!.scores_saved);
    else {
      const player = this.player(seat);
      if (!player) return;
      view = playerView(f, player, seat.browsing);
    }
    // Most changes mean nothing to most phones, so only send what's different.
    const body = `"question":${JSON.stringify(questionOf(f.state, f.content)?.id ?? null)},"view":${JSON.stringify(view)}`;
    if (this.lastSent.get(ws) === body) return;
    try {
      ws.send(`{"type":"view","now":${now},${body}}`);
      this.lastSent.set(ws, body);
    } catch { /* closing */ }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try { ws.send(JSON.stringify(message)); } catch { /* closing */ }
  }

  private refuse(ws: WebSocket, reason: RefusalReason): void {
    this.send(ws, { type: 'refused', reason, message: REFUSALS[reason] });
    ws.serializeAttachment({ role: 'new' } satisfies Seat);
    try { ws.close(4000, reason); } catch { /* already closing */ }
  }

  private dropRemoved(): void {
    for (const ws of this.ctx.getWebSockets()) {
      const seat = this.seat(ws);
      if (seat.role === 'player' && !this.player(seat)) this.refuse(ws, 'removed');
    }
  }

  private seat(ws: WebSocket): Seat {
    return (ws.deserializeAttachment() as Seat | null) ?? { role: 'new' };
  }
  private seatAt(ws: WebSocket, seat: Seat): void {
    ws.serializeAttachment(seat);
    this.lastSent.delete(ws);
    this.sendView(ws, frame(this.saved!.state, this.content!), Date.now());
  }
  private player(seat: Seat): Player | null {
    return seat.role === 'player' ? (this.saved?.state.players.find((p) => p.id === seat.player) ?? null) : null;
  }
  private online(leaving?: WebSocket): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const seat = this.seat(ws);
      if (ws !== leaving && seat.role === 'player' && seat.player) ids.add(seat.player);
    }
    return ids;
  }

  /** A stuck or hostile phone can't flood the room. Generous for fast typing. */
  private allow(ws: WebSocket): boolean {
    const now = Date.now();
    const b = this.budget.get(ws) ?? { tokens: 60, at: now };
    b.tokens = Math.min(60, b.tokens + ((now - b.at) / 1000) * 20) - 1;
    b.at = now;
    this.budget.set(ws, b);
    return b.tokens >= 0;
  }

  // -------------------------------------------------------------------------
  // Timers and saving
  // -------------------------------------------------------------------------

  private async save(): Promise<void> {
    await this.ctx.storage.put('room', this.saved);
  }

  /** When to clear the room out if nothing else happens. */
  private expiry(): number {
    const s = this.saved!;
    if (s.finished_at !== null && s.state.kind === 'live') return s.finished_at + KEEP_FINISHED_MS;
    return s.touched_at + (s.state.kind === 'practice' ? KEEP_PRACTICE_MS : KEEP_IDLE_MS);
  }

  /**
   * A timeout does the work on time. The alarm is the backup, for when the room
   * was asleep or restarted in between.
   */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.saved) return;
    const now = Date.now();
    const wake = nextWake(this.saved.state);
    if (wake !== null) this.timer = setTimeout(() => void this.due(), Math.max(0, wake - now));
    const alarm = wake !== null ? wake + 1000 : this.saved.scores_saved === false ? now + RETRY_SAVE_MS : this.expiry();
    // An alarm that rings early only re-arms itself, so don't write a new one each time.
    if (this.alarmAt !== null && this.alarmAt > now && this.alarmAt <= alarm + 500) return;
    this.alarmAt = alarm;
    void this.ctx.storage.setAlarm(alarm);
  }

  private async due(): Promise<void> {
    if (!this.saved || !this.content) return;
    if (tick(this.saved.state, this.content, Date.now())) await this.changed();
    else this.arm();
  }

  async alarm(): Promise<void> {
    this.alarmAt = null;
    if (!this.saved) return;
    if (this.saved.scores_saved === false) await this.saveScores();
    if (Date.now() >= this.expiry() && this.saved.scores_saved !== false) {
      if (this.saved.finished_at === null) await this.abandon();
      for (const ws of this.ctx.getWebSockets()) this.refuse(ws, 'ended');
      return this.wipe();
    }
    await this.due();
  }

  private async wipe(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.saved = null;
    this.content = null;
    this.alarmAt = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  private async saveScores(): Promise<void> {
    const saved = this.saved!;
    const { state, session_id } = saved;
    if (!session_id) return;
    let ok = false;
    try {
      const { error } = await getSupabase(this.env).rpc('quiz_session_finish', {
        p_session_id: session_id,
        p_rounds: this.content!.rounds.map((_, i) => labelOf(state, this.content!, i)),
        p_player_count: state.players.length,
        p_results: results(state, this.content!),
        p_stats: statsOf(state),
      });
      ok = !error;
      if (error) console.error('[quiz] scores not saved', error.message);
    } catch (err) {
      console.error('[quiz] scores not saved', err);
    }
    // The host may have undone the ending while that was on its way.
    if (this.saved !== saved || saved.finished_at === null) return;
    saved.scores_saved = ok;
    await this.save();
    this.arm();
    this.broadcast();
  }

  private async abandon(): Promise<void> {
    if (!this.saved?.session_id) return;
    try {
      await getSupabase(this.env).from('quiz_sessions')
        .update({ status: 'abandoned', ended_at: new Date().toISOString() }).eq('id', this.saved.session_id).eq('status', 'open');
    } catch (err) {
      console.error('[quiz] could not close an abandoned quiz', err);
    }
  }
}

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_');
}

/** Compares without giving away how much matched. */
function sameKey(given: unknown, wanted: string): boolean {
  if (typeof given !== 'string' || given.length !== wanted.length) return false;
  let diff = 0;
  for (let i = 0; i < wanted.length; i++) diff |= given.charCodeAt(i) ^ wanted.charCodeAt(i);
  return diff === 0;
}
