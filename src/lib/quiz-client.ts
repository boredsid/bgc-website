// A lasting connection to a quiz room, for phones, the big screen and host
// controls. It reconnects by itself, keeps the room's clock, and sends an answer
// again if the connection dropped on the way.
//
// Copied to admin/src/lib/quizClient.ts. Edit src/lib/quiz-client.ts, then run
// `npm run quiz:sync` in worker/. A test compares them.
import { useEffect, useRef, useState } from 'react';
import type { ClientMessage, RefusalReason, RoomView, ServerMessage } from './quiz-protocol';

export interface RoomSnapshot {
  view: RoomView | null;
  /** What an answer or a press has to quote. */
  question: string | null;
  status: 'connecting' | 'open' | 'retrying' | 'refused';
  refusal: { reason: RefusalReason | 'offline'; message: string } | null;
  /** The last thing that didn't work. `id` changes each time, so it can be shown twice. */
  problem: { id: number; message: string } | null;
}

export interface RoomOptions {
  /** https://api.boardgamecompany.in */
  api: string;
  code: string;
  /** Asked for on every connection, because host tickets only work once. Null stops trying. */
  hello: () => Promise<ClientMessage | null>;
}

const KEEP_ALIVE_MS = 25_000;
const SILENT_MS = 60_000;
const SYNC_EVERY_MS = 45_000;
const SYNC_SAMPLES = 5;

export class RoomClient {
  snapshot: RoomSnapshot = { view: null, question: null, status: 'connecting', refusal: null, problem: null };
  private socket: WebSocket | null = null;
  private closed = false;
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private lastHeard = 0;
  private offset = 0;
  private bestTrip = Infinity;
  private samplesLeft = 0;
  private lastSync = 0;
  private problems = 0;
  /** An answer the room hasn't confirmed yet. */
  private unsent: Extract<ClientMessage, { type: 'draft' | 'lock' }> | null = null;
  private reconnected = false;

  constructor(private options: RoomOptions, private changed: (s: RoomSnapshot) => void) {
    void this.connect();
    this.heartbeat = setInterval(() => this.beat(), 5000);
    window.addEventListener('online', this.wake);
    document.addEventListener('visibilitychange', this.wake);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.heartbeat);
    window.removeEventListener('online', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
    this.socket?.close(1000);
  }

  /** The room's clock, in ms. */
  now(): number {
    return this.local() + this.offset;
  }

  send(message: ClientMessage): void {
    if (message.type === 'draft' || message.type === 'lock') this.unsent = message;
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  /** Doesn't jump when the phone corrects its own clock. */
  private local(): number {
    return performance.timeOrigin + performance.now();
  }

  private set(change: Partial<RoomSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    if (!this.closed) this.changed(this.snapshot);
  }

  private async connect(): Promise<void> {
    clearTimeout(this.retry);
    if (this.closed) return;
    let hello: ClientMessage | null;
    try {
      hello = await this.options.hello();
    } catch {
      return this.again();
    }
    if (this.closed) return;
    if (!hello) return this.set({ status: 'refused', refusal: { reason: 'not_allowed', message: 'This quiz has ended.' } });

    const url = `${this.options.api.replace(/^http/, 'ws')}/api/quiz/live?code=${encodeURIComponent(this.options.code)}`;
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      this.lastHeard = Date.now();
      this.reconnected = true;
      socket.send(JSON.stringify(hello));
      this.sync();
    };
    socket.onmessage = (e) => { if (this.socket === socket) this.receive(String(e.data)); };
    socket.onclose = () => { if (this.socket === socket) { this.socket = null; this.again(); } };
  }

  private again(): void {
    if (this.closed || this.snapshot.status === 'refused') return;
    this.set({ status: this.snapshot.view ? 'retrying' : 'connecting' });
    const wait = Math.min(8000, 400 * 2 ** this.attempt++) * (0.7 + Math.random() * 0.6);
    this.retry = setTimeout(() => void this.connect(), wait);
  }

  private receive(raw: string): void {
    this.lastHeard = Date.now();
    if (raw === 'pong') return;
    const message = JSON.parse(raw) as ServerMessage;
    switch (message.type) {
      case 'view': {
        this.attempt = 0;
        // Good enough until the first proper sync.
        if (this.bestTrip === Infinity) this.offset = message.now - this.local();
        this.set({ view: message.view, question: message.question, status: 'open' });
        this.settle(message);
        return;
      }
      case 'pong': {
        const trip = this.local() - message.t;
        if (trip < this.bestTrip) {
          this.bestTrip = trip;
          this.offset = message.now - (message.t + trip / 2);
        }
        if (--this.samplesLeft > 0) this.ping(message.now);
        return;
      }
      case 'refused':
        this.set({ status: 'refused', refusal: { reason: message.reason, message: message.message } });
        return;
      case 'problem':
        this.set({ problem: { id: ++this.problems, message: message.message } });
    }
  }

  /** After reconnecting, sends an answer the room missed. Once, so a refused one can't loop. */
  private settle({ view, question }: Extract<ServerMessage, { type: 'view' }>): void {
    const mine = this.unsent;
    const missed = this.reconnected;
    this.reconnected = false;
    if (!mine || view.role !== 'player') return;
    const has = view.answer;
    const same = has && (mine.option !== undefined ? has.option === mine.option : has.text === (mine.text ?? '').replace(/\s+/g, ' '));
    if (question !== mine.question || view.stage !== 'open' || has?.locked || (same && mine.type === 'draft')) this.unsent = null;
    else if (missed) this.socket?.send(JSON.stringify(mine));
  }

  private ping(echo: number | null): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: 'ping', t: this.local(), echo } satisfies ClientMessage));
  }
  private sync(): void {
    this.lastSync = Date.now();
    this.bestTrip = Infinity;
    this.samplesLeft = SYNC_SAMPLES;
    this.ping(null);
  }

  private beat(): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (now - this.lastHeard > SILENT_MS) return socket.close(4001);
    if (now - this.lastHeard > KEEP_ALIVE_MS) socket.send('ping');
    if (now - this.lastSync > SYNC_EVERY_MS && document.visibilityState === 'visible') this.sync();
  }

  /** Back from a locked phone or a dropped network: don't wait for the next try. */
  private wake = (): void => {
    if (this.closed || document.visibilityState !== 'visible' || this.snapshot.status === 'refused') return;
    const socket = this.socket;
    if (!socket || socket.readyState > WebSocket.OPEN) {
      this.attempt = 0;
      void this.connect();
      return;
    }
    if (socket.readyState !== WebSocket.OPEN) return;
    // It may look open and be dead. No reply in 3 seconds means start again.
    const asked = Date.now();
    this.sync();
    setTimeout(() => { if (this.socket === socket && this.lastHeard < asked) { this.socket = null; socket.close(4001); this.attempt = 0; void this.connect(); } }, 3000);
  };
}

/** Connects while `options` is set. Changing `key` starts afresh. */
export function useQuizRoom(options: RoomOptions | null, key: string): RoomSnapshot & { client: RoomClient | null } {
  const [client, setClient] = useState<RoomClient | null>(null);
  const [snapshot, setSnapshot] = useState<RoomSnapshot>({ view: null, question: null, status: 'connecting', refusal: null, problem: null });
  const latest = useRef(options);
  latest.current = options;
  const active = options !== null;
  useEffect(() => {
    if (!latest.current) return;
    setSnapshot({ view: null, question: null, status: 'connecting', refusal: null, problem: null });
    const { api, code } = latest.current;
    const c = new RoomClient({ api, code, hello: () => latest.current?.hello() ?? Promise.resolve(null) }, setSnapshot);
    setClient(c);
    return () => { c.close(); setClient(null); };
  }, [active, key]);
  return { ...snapshot, client };
}

/** Whole seconds left on a timer, kept up to date. Null when there's no timer. */
export function useCountdown(view: RoomView | null, client: RoomClient | null): number | null {
  const timer = view && view.role !== 'picker' ? view.timer : null;
  const left = () => (timer ? Math.max(0, Math.ceil((timer.left_ms ?? timer.deadline! - (client?.now() ?? Date.now())) / 1000)) : null);
  const [, redraw] = useState(0);
  const running = timer !== null && timer.deadline !== null;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => redraw((n) => n + 1), 200);
    return () => clearInterval(id);
  }, [running, timer?.deadline]);
  return left();
}
