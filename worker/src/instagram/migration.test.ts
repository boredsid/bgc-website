import assert from 'node:assert/strict';
import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, it } from 'vitest';
import { openTestDb } from './test-db';

// Migration 045's functions, run for real: who gets to answer, and when.

let db: PGlite;
beforeAll(async () => { db = await openTestDb(); }, 60_000);

const q = async (s: string, p: any[] = []): Promise<any[]> => (await db.query(s, p)).rows;
const one = async (s: string, p?: any[]): Promise<any> => Object.values((await q(s, p))[0] ?? {})[0];
const reset = async (mode = 'live') => { await db.exec(`truncate instagram_threads, instagram_messages, instagram_usage_daily cascade; update instagram_bot_settings set mode='${mode}', max_replies_per_person_per_day=20, daily_budget_usd=0.5, retention_days=7`); };
const t = (name: string, fn: () => Promise<void>) => it(name, async () => { await reset(); await fn(); });
const inbound = (mid: string, text = 'hi', who = 'u1', at = new Date()) => one(`select instagram_record_customer_message($1,$2,'text',$3,$4)`, [who, mid, text, at.toISOString()]);
const claim = (id: string) => one('select instagram_claim_turn($1)', [id]);
const begin = (id: string, text = 'reply text', by: string | null = null) => one('select instagram_begin_send($1,$2,$3)', [id, text, by]);
const finish = (id: string, st = 'sent', mids: string[] = []) => one('select instagram_finish_send($1,$2,$3)', [id, st, mids]);
const echo = (mid: string, text: string, who = 'u1', at = new Date()) => one(`select instagram_record_echo($1,$2,'text',$3,$4)`, [who, mid, text, at.toISOString()]);
const handoff = (id: string, code = 'unsure') => one('select instagram_hand_off($1,$2,$3)', [id, code, 'why']);
const th = async (who = 'u1') => (await q('select * from instagram_threads where ig_user_id=$1', [who]))[0];
const msg = async (id: string) => (await q('select * from instagram_messages where id=$1', [id]))[0];
const day = async () => (await q('select * from instagram_usage_daily'))[0];
const ago = (min: number) => new Date(Date.now() - min * 60000);
const rejects = (s: string, p?: any[]) => assert.rejects(() => db.query(s, p));

t('happy path', async () => {
  const m = await inbound('a'); assert.equal(m.is_new, true);
  const c = await claim(m.message_id); assert.equal(c.outcome, 'claimed');
  const b = await begin(c.reply_id); assert.equal(b.outcome, 'send'); assert.equal(b.ig_user_id, 'u1');
  await finish(c.reply_id, 'sent', ['out1']);
  assert.equal(await echo('out1', 'reply text'), 'ours');
  assert.equal((await th()).status, 'bot'); assert.equal((await msg(m.message_id)).status, 'answered');
  const d = await day(); assert.equal(d.messages_in, 1); assert.equal(d.replies_sent, 1);
});
t('duplicate delivery', async () => {
  const a = await inbound('a'), b = await inbound('a');
  assert.equal(b.is_new, false); assert.equal(b.message_id, a.message_id); assert.equal((await day()).messages_in, 1);
  assert.equal((await claim(a.message_id)).outcome, 'claimed'); assert.equal((await claim(a.message_id)).outcome, 'already_handled');
});
t('two quick messages give one reply', async () => {
  const a = await inbound('a'), b = await inbound('b');
  assert.equal((await claim(a.message_id)).outcome, 'newer_message');
  const c = await claim(b.message_id); await begin(c.reply_id); await finish(c.reply_id, 'sent', ['o']);
  assert.equal((await msg(a.message_id)).status, 'answered');
});
t('newer message mid-generation', async () => {
  const a = await inbound('a'); const c = await claim(a.message_id); const b = await inbound('b');
  assert.equal((await begin(c.reply_id)).outcome, 'newer_message'); assert.equal((await claim(b.message_id)).outcome, 'claimed');
});
t('message arriving during send still gets its own reply', async () => {
  const a = await inbound('a'); const c = await claim(a.message_id); await begin(c.reply_id); const b = await inbound('b');
  await finish(c.reply_id, 'sent', ['o']); assert.equal((await msg(b.message_id)).status, 'received');
  assert.equal((await claim(b.message_id)).outcome, 'claimed');
});
t('teammate steps in mid-generation', async () => {
  const a = await inbound('a', 'hi', 'u1', ago(1)); const c = await claim(a.message_id);
  assert.equal(await echo('h1', 'a human wrote this'), 'teammate');
  assert.equal((await begin(c.reply_id)).outcome, 'already_handled'); assert.equal((await msg(c.reply_id)).status, 'discarded');
  const s = await th(); assert.equal(s.status, 'human'); assert.ok(new Date(s.paused_until) > new Date(Date.now() + 23 * 3600e3));
  assert.equal((await claim((await inbound('b')).message_id)).outcome, 'paused');
});
t('pause expires', async () => {
  await inbound('a', 'hi', 'u1', ago(60 * 30)); await echo('h1', 'human', 'u1', ago(60 * 25));
  assert.equal((await claim((await inbound('b')).message_id)).outcome, 'claimed'); assert.equal((await th()).status, 'bot');
});
t('indefinite pause survives a teammate reply', async () => {
  const a = await inbound('a'); await db.exec(`update instagram_threads set status='human', paused_until=null`);
  await echo('h', 'human'); assert.equal((await th()).paused_until, null);
  assert.equal((await claim((await inbound('b', 'x', 'u1', new Date(Date.now() + 50))).message_id)).outcome, 'paused');
});
t('echo before send returns, two parts', async () => {
  const a = await inbound('a'); const c = await claim(a.message_id);
  await begin(c.reply_id, 'This is the first long part.  And here is the second long part.');
  assert.equal(await echo('p1', 'This is the first long part.'), 'ours');
  assert.equal(await echo('p2', 'And here is the second long part.') , 'ours', 'second part');
  await finish(c.reply_id, 'sent', ['p1', 'p2']);
  assert.deepEqual((await msg(c.reply_id)).part_mids.sort(), ['p1', 'p2']); assert.equal((await day()).replies_sent, 1); assert.equal((await th()).status, 'bot');
});
t('unclear split reply: both late echoes are ours', async () => {
  const a = await inbound('a'); const c = await claim(a.message_id); await begin(c.reply_id, 'This is the first long part. And here is the second long part.');
  await finish(c.reply_id, 'unclear'); await handoff(a.message_id, 'send_failed');
  assert.equal(await echo('p1', 'This is the first long part.'), 'ours'); assert.equal(await echo('p2', 'And here is the second long part.'), 'ours');
  assert.equal((await th()).status, 'bot'); assert.equal((await day()).replies_sent, 1); assert.equal((await msg(a.message_id)).status, 'answered');
});
t('echo, then our request times out', async () => {
  const a = await inbound('a'); const c = await claim(a.message_id); await begin(c.reply_id); await echo('o', 'reply text');
  await finish(c.reply_id, 'unclear'); assert.equal((await msg(c.reply_id)).status, 'sent'); assert.equal((await day()).replies_sent, 1);
});
t('teammate repeating the bot word for word is still a teammate', async () => {
  const a = await inbound('a', 'hi', 'u1', ago(1)); const c = await claim(a.message_id); await begin(c.reply_id, 'We are open from noon tomorrow'); await finish(c.reply_id, 'sent', ['o']);
  assert.equal(await echo('h', 'We are open from noon tomorrow'), 'teammate');
});
t('misfiled echoes are undone', async () => {
  const a = await inbound('a', 'hi', 'u1', ago(1)); const c = await claim(a.message_id); await begin(c.reply_id, 'original wording');
  assert.equal(await echo('p1', 'altered one'), 'teammate'); assert.equal(await echo('p2', 'altered two'), 'teammate');
  await finish(c.reply_id, 'sent', ['p1', 'p2']); const s = await th(); assert.equal(s.status, 'bot'); assert.equal(s.last_human_at, null);
  assert.equal(await one(`select count(*)::int from instagram_messages where author='teammate'`), 0);
});
t('short teammate text during a send is not ours', async () => {
  const a = await inbound('a', 'hi', 'u1', ago(1)); const c = await claim(a.message_id); await begin(c.reply_id, 'Yes ok come along');
  assert.equal(await echo('h', 'ok'), 'teammate');
});
t('unclear then echo confirms', async () => {
  const a = await inbound('a'); const c = await claim(a.message_id); await begin(c.reply_id); await finish(c.reply_id, 'unclear');
  await handoff(a.message_id, 'send_failed'); assert.equal((await th()).status, 'needs_human');
  assert.equal(await echo('o', 'reply text'), 'ours'); assert.equal((await msg(c.reply_id)).status, 'sent');
  const s = await th(); assert.equal(s.status, 'bot', 'a late echo should clear needs_human');
});
t('hand off and teammate clears it', async () => {
  const a = await inbound('a', 'hi', 'u1', ago(1)); assert.equal(await handoff(a.message_id), true); assert.equal(await handoff(a.message_id), false);
  const d = await day(); assert.equal(d.hand_offs, 1); assert.deepEqual(d.hand_off_reasons, { unsure: 1 });
  assert.equal((await claim((await inbound('b')).message_id)).outcome, 'waiting_for_human');
  await echo('h', 'human', 'u1', new Date(Date.now() + 1000)); const s = await th(); assert.equal(s.status, 'human'); assert.equal(s.needs_human_since, null); assert.equal(s.reason, null);
});
t('hand off is a no-op after a teammate replied', async () => {
  const a = await inbound('a', 'hi', 'u1', ago(1)); await echo('h', 'human'); assert.equal(await handoff(a.message_id), false); assert.equal((await th()).status, 'human');
});
t('off / draft modes', async () => {
  await reset('off'); const a = await inbound('a'); assert.equal((await claim(a.message_id)).outcome, 'off');
  await reset('draft'); const b = await inbound('b'); const c = await claim(b.message_id);
  assert.equal((await begin(c.reply_id)).outcome, 'draft');
  const [x, y] = [await begin(c.reply_id, 'edited', 'admin'), await begin(c.reply_id, 'edited', 'admin2')];
  assert.equal(x.outcome, 'send'); assert.equal(y.outcome, 'already_handled'); assert.equal((await msg(c.reply_id)).sent_by, 'admin');
});
t('stale draft is replaced', async () => {
  await reset('draft'); const a = await inbound('a'); const c = await claim(a.message_id); await begin(c.reply_id);
  const b = await inbound('b'); assert.equal((await begin(c.reply_id, 'x', 'admin')).outcome, 'newer_message');
  assert.equal((await claim(b.message_id)).outcome, 'claimed');
});
t('limits', async () => {
  await db.exec('update instagram_bot_settings set max_replies_per_person_per_day=1');
  const a = await inbound('a'); const c = await claim(a.message_id); await begin(c.reply_id); await finish(c.reply_id);
  assert.equal((await claim((await inbound('b')).message_id)).outcome, 'person_limit');
  await db.query('select instagram_record_usage(10,5,3,0.3)'); assert.equal(Number(await one('select instagram_record_usage(10,5,3,0.25)')), 0.55);
  assert.equal((await claim((await inbound('c', 'x', 'u2')).message_id)).outcome, 'budget');
});
t('crashed generation is retried, then given up', async () => {
  const a = await inbound('a'); await claim(a.message_id);
  for (const want of ['claimed', 'claimed', 'gave_up']) { await db.exec(`update instagram_messages set updated_at=now()-interval '3 min'`); assert.equal((await claim(a.message_id)).outcome, want); }
});
t('closed window', async () => { const a = await inbound('a', 'x', 'u1', ago(60 * 25)); assert.equal((await claim(a.message_id)).outcome, 'window_closed'); });
t('admin reply', async () => {
  const a = await inbound('a', 'hi', 'u1', ago(1)); await handoff(a.message_id);
  const id = await one(`insert into instagram_messages(thread_id,direction,author,text,status,sent_by) values ($1,'out','teammate','hello there','sending','admin') returning id`, [a.thread_id]);
  assert.equal(await echo('o', 'hello there'), 'ours'); await finish(id, 'sent', ['o']); assert.equal((await th()).status, 'human'); assert.equal((await day()).replies_sent, 0);
  assert.equal(await one(`select count(*)::int from instagram_messages where author='teammate'`), 1);
});
t('alerts once a day', async () => { assert.equal(await one(`select instagram_mark_alert('x')`), true); assert.equal(await one(`select instagram_mark_alert('x')`), false); assert.equal(await one(`select instagram_mark_alert('y')`), true); });
t('purge', async () => {
  const a = await inbound('a'), b = await inbound('b', 'x', 'u2'), c = await inbound('c', 'x', 'u3'); await handoff(b.message_id);
  const k = await claim(a.message_id); await begin(k.reply_id); await finish(k.reply_id);
  await db.exec(`update instagram_messages set created_at=now()-interval '8 days' where thread_id<>'${c.thread_id}'; update instagram_threads set created_at=now()-interval '8 days'`);
  assert.deepEqual(await one('select instagram_purge()'), { messages: 2, threads: 1 });
  assert.equal(await th('u1'), undefined); assert.ok(await th('u2')); assert.ok(await th('u3')); assert.equal((await day()).messages_in, 3);
});
t('constraints', async () => {
  await rejects(`insert into instagram_bot_answers(title,action) values ('x','answer')`);
  await rejects(`update instagram_bot_settings set mode='on'`); await rejects(`update instagram_connection set status='connected'`);
  await rejects(`update community_details set contact_whatsapp='+91 96'`); await rejects(`insert into instagram_bot_settings(id,voice_notes,intro_line) values (true,'x','y')`);
  await rejects(`select instagram_hand_off(gen_random_uuid(),'x')`).catch(() => {});
});
t('versions, seeds and access', async () => {
  const v = await one('select version from community_details'); await db.exec(`update community_details set about='x'`); assert.equal(await one('select version from community_details'), v + 1);
  assert.equal(await one('select count(*)::int from instagram_bot_answers'), 15); assert.equal(await one('select count(*)::int from instagram_bot_settings'), 1);
  for (const r of ['anon', 'authenticated']) {
    await db.exec(`set role ${r}`);
    try {
      if (r === 'anon') await rejects('select * from instagram_connection'); else assert.equal((await q('select * from instagram_connection')).length, 0);
      await rejects('select instagram_purge()'); await rejects(`select instagram_record_echo('a','b','text','c',now())`); await rejects('select instagram_claim_turn(gen_random_uuid())');
    } finally { await db.exec('reset role'); }
  }
  await db.exec('set role service_role'); try { await q('select instagram_purge()'); } finally { await db.exec('reset role'); }
  assert.deepEqual((await q('select * from analytics.instagram_daily')).length, 0);
});
