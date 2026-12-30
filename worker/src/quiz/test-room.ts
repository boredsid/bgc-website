// Tests only: enough of Cloudflare to run real rooms in Node, and the quiz
// migrations in an in-memory Postgres.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Env } from '../index';
import type { ClientMessage, HostAction, RoomView, ServerMessage } from './protocol';
import { QuizRoom } from './room';

export async function openQuizDb(): Promise<PGlite> {
  const db = new PGlite({ parsers: { 1184: (v: string) => v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00') } });
  await db.exec(`create role anon; create role authenticated; create role service_role;
    alter default privileges in schema public grant all on tables to anon;
    grant usage on schema public to anon, authenticated, service_role;
    create schema analytics; create role analytics_ro;
    create schema storage; create table storage.buckets (id text primary key, name text, public boolean);
    create table events (id uuid primary key default gen_random_uuid(), name text not null, date timestamptz not null,
      ends_at timestamptz, is_online boolean not null default false, venue_name text, is_published boolean not null default true);`);
  for (const name of ['051_quizzes', '053_quiz_teams_and_rounds', '054_quiz_results_and_media']) {
    const sql = readFileSync(fileURLToPath(new URL(`../../../supabase/migrations/${name}.sql`, import.meta.url).href), 'utf8');
    await db.exec(sql);
    await db.exec(sql); // must be safe to run twice
  }
  return db;
}

type AnyFn = (...args: any[]) => any;

/** The room's end of a connection. */
class FakeSocket {
  attachment: unknown = null;
  open = true;
  constructor(readonly phone: Client) {}
  serializeAttachment(v: unknown) { this.attachment = structuredClone(v); }
  deserializeAttachment() { return structuredClone(this.attachment); }
  send(data: string) { if (!this.open) throw new Error('closed'); this.phone.receive(data); }
  close(code?: number, reason?: string) { this.open = false; this.phone.closed ??= { code, reason }; }
}

/** A phone, screen or host. */
export class Client {
  messages: ServerMessage[] = [];
  closed: { code?: number; reason?: string } | null = null;
  socket!: FakeSocket;
  constructor(readonly room: FakeRoom) {}
  receive(data: string) { this.messages.push(JSON.parse(data) as ServerMessage); }
  async say(message: ClientMessage | string) {
    await this.room.object.webSocketMessage(this.socket as unknown as WebSocket, typeof message === 'string' ? message : JSON.stringify(message));
  }
  get last() { return [...this.messages].reverse().find((m) => m.type === 'view') as Extract<ServerMessage, { type: 'view' }> | undefined; }
  get view(): any { return this.last?.view as RoomView; }
  get question(): string { return this.last!.question!; }
  get problem() { return [...this.messages].reverse().find((m) => m.type === 'problem' || m.type === 'refused') as { message: string; reason?: string } | undefined; }
  /** Presses a host button at the step the host is looking at. */
  press(action: { type: HostAction['type'] } & Record<string, unknown>) { return this.say({ type: 'do', action: { step: this.view.step, ...action } as HostAction }); }
  async leave(code = 1001) { this.socket.open = false; this.room.sockets.delete(this.socket); await this.room.object.webSocketClose(this.socket as unknown as WebSocket, code); }
}

export class FakeRoom {
  sockets = new Set<FakeSocket>();
  data = new Map<string, unknown>();
  alarm: number | null = null;
  object!: QuizRoom;
  private ready: Promise<unknown> = Promise.resolve();
  constructor(readonly env: Env) { this.start(); }

  /** As when Cloudflare restarts a room, or wakes it: memory goes, storage and connections stay. */
  start() {
    const ctx = {
      storage: {
        get: async (k: string) => structuredClone(this.data.get(k)),
        put: async (k: string, v: unknown) => void this.data.set(k, structuredClone(v)),
        deleteAll: async () => this.data.clear(),
        getAlarm: async () => this.alarm,
        setAlarm: async (at: number) => { this.alarm = at; },
        deleteAlarm: async () => { this.alarm = null; },
      },
      setWebSocketAutoResponse() {},
      blockConcurrencyWhile: (fn: AnyFn) => (this.ready = fn()),
      acceptWebSocket: (ws: FakeSocket) => this.sockets.add(ws),
      getWebSockets: () => [...this.sockets].filter((s) => s.open),
    };
    const real = new QuizRoom(ctx as unknown as DurableObjectState, this.env);
    // Cloudflare holds every call back until the room has loaded.
    this.object = new Proxy(real, {
      get: (target, key) => {
        const value = (target as unknown as Record<string | symbol, unknown>)[key];
        return typeof value === 'function' ? async (...args: unknown[]) => { await this.ready; return (value as AnyFn).apply(target, args); } : value;
      },
    });
    return this.ready;
  }
  async connect(): Promise<Client> {
    await this.ready;
    const client = new Client(this);
    client.socket = new FakeSocket(client);
    nextSocket = client.socket;
    await this.object.fetch(new Request('https://room/', { headers: { Upgrade: 'websocket' } }));
    return client;
  }
  async ring() { this.alarm = null; await this.object.alarm(); }
}

let nextSocket: FakeSocket;

/** Stands in for env.QUIZ_ROOM. Call once per test. */
export function fakeRooms(env: Env) {
  const rooms = new Map<string, FakeRoom>();
  const g = globalThis as Record<string, unknown>;
  g.WebSocketPair = class { 0 = {}; 1 = nextSocket; };
  g.WebSocketRequestResponsePair = class {};
  // Node's Response refuses 101, and nothing here needs the client half.
  const RealResponse = globalThis.Response;
  g.Response = class extends RealResponse {
    constructor(b?: BodyInit | null, init?: ResponseInit) { super(b, init?.status === 101 ? { ...init, status: 200 } : init); }
  };
  (env as unknown as Record<string, unknown>).QUIZ_ROOM = {
    idFromName: (name: string) => name,
    get: (name: string) => {
      if (!rooms.has(name)) rooms.set(name, new FakeRoom(env));
      return rooms.get(name)!.object;
    },
  };
  return { rooms, restore: () => { g.Response = RealResponse; } };
}
