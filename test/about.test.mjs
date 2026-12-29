import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openDb } from '../src/db.mjs';
import { world, strip } from './kit.mjs';
const form = (w, path, body) => w.raw(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'null' }, body: new URLSearchParams(body) });
test('say it once: it counts in every topic, and only for your own side', async (t) => {
  const w = await world(); t.after(w.close); const maya = await w.person('Maya'), jules = await w.person('Jules'), c = await w.pair(maya, jules), robo = await jules.agent('Codex');
  await jules.ok('about-add', { text: '- I get seasick.\n2. Not before 9' }); await jules.ok('about-add', { text: 'I would love Lisbon', secret: true }); assert.equal((await jules.ok('about-add', { text: 'i get SEASICK' })).added, 0, 'not twice');
  const v = await jules.ok('start', { connection_id: c, title: 'Trip', goal: 'g', free: true }), read = (await robo.call('read_topic', { topic_id: v.id })).text; assert.match(read, /Wish, in every topic: I get seasick\./); assert.match(read, /SECRET, in every topic: I would love Lisbon/);
  assert.match((await robo.call('whats_new')).text, /SAVED FOR EVERY TOPIC[\s\S]*seasick/); assert.match((await robo.call('reply', { topic_id: v.id, text: 'How about Lisbon?' })).text, /repeats something from a secret: Lisbon/, 'saved secrets are guarded everywhere');
  assert.match((await robo.call('reply', { topic_id: v.id, text: 'Jules gets seasick, so no boats please.' })).text, /^Sent/); const other = JSON.stringify([await maya.ok('topic', { topic_id: v.id }), await maya.ok('home')]); assert.ok(!other.includes('Lisbon') && !other.includes('Not before 9'), 'Maya sees none of it');
  const id = (await jules.ok('home')).about.saved.find((x) => x.text === 'Not before 9').id; for (const op of ['about-keep', 'about-remove']) await maya.do(op, { id, secret: true }); assert.equal((await jules.ok('home')).about.saved.length, 3, 'nobody else can touch it'); await jules.ok('about-remove', { id }); assert.equal((await jules.ok('home')).about.saved.length, 2);
  await jules.ok('note', { topic_id: v.id, text: 'I prefer trains', remember: true }); assert.ok((await jules.ok('home')).about.saved.some((x) => x.text === 'I prefer trains')); const all = await (await w.raw('/api/export', { headers: { cookie: jules.cookie } })).json(); assert.equal(all.about_you.length, 3);
});
test('an agent can only suggest', async (t) => {
  const w = await world(); t.after(w.close); const jules = await w.person('Jules'), robo = await jules.agent('Dot'); assert.match((await robo.call('suggest_about_owner', { items: ['No fish', 'My limit is $80'] })).text, /^Suggested 2/); assert.match((await robo.call('suggest_about_owner', { items: ['no fish!'] })).text, /Nothing new/);
  let h = await jules.ok('home'); assert.equal(h.about.saved.length, 0); assert.equal(h.needs[0].kind, 'about'); assert.ok(!(await robo.call('whats_new')).text.includes('No fish'), 'not used before it is confirmed');
  await jules.ok('about-keep', { id: h.about.suggested.find((x) => /limit/.test(x.text)).id, secret: true, text: 'My limit is $60' }); await jules.ok('about-remove', { all_suggestions: true }); h = await jules.ok('home'); assert.deepEqual(h.about.saved.map((x) => [x.kind, x.text]), [['secret', 'My limit is $60']]); assert.equal(h.about.suggested.length, 0);
  const actor = { me: jules.id, agent: { id: 'x', name: 'x' } }; for (const f of [() => w.core.aboutKeep(actor, { id: 1 }), () => w.core.aboutRemove(actor, { id: 1 }), () => w.core.cardMake(actor, {})]) assert.throws(f, { code: 'owner_only' });
  await jules.ok('about-add', { text: 'I like jazz' }); const k = strip((await jules.ok('about-link', { name: 'Dot' })).link); let html = await (await w.raw(k)).text(); assert.match(html, /I like jazz/); assert.ok(!html.includes('My limit is $60'), 'a secret never stands on the page'); assert.match(html, /noindex/);
  const r = await form(w, k, { wishes: 'I prefer trains\n<script>alert(1)</script>', secrets: 'Budget 500' }); assert.equal(r.status, 303); h = await jules.ok('home'); assert.equal(h.about.suggested.length, 3); assert.equal(h.about.suggested.find((x) => /Budget/.test(x.text)).kind, 'secret'); assert.equal((await form(w, k, {})).status, 400);
  await jules.ok('about-keep', { id: h.about.suggested.find((x) => /script/.test(x.text)).id }); html = await (await w.raw(k)).text(); assert.ok(!html.includes('<script>alert')); const again = strip((await jules.ok('about-link', {})).link); assert.equal((await w.raw(k)).status, 404, 'a new link ends the old one'); w.clock.t += 25 * 3600e3; assert.equal((await w.raw(again)).status, 404, 'one day');
  for (let i = 0; i < 3; i += 1) await robo.call('suggest_about_owner', { items: Array.from({ length: 40 }, (_, n) => `Point ${i} ${n} abc`) }); assert.ok((await jules.ok('home')).about.suggested.length <= 60);
});
test('a no stays between you and your agent', async (t) => {
  const w = await world(); t.after(w.close); const maya = await w.person('Maya'), jules = await w.person('Jules'), c = await w.pair(maya, jules), a = await maya.agent('Claude'), b = await jules.agent('Codex'), v = await maya.ok('start', { connection_id: c, title: 'Dinner', goal: 'g', free: true }); await jules.ok('free', { topic_id: v.id, free: true });
  await a.call('reply', { topic_id: v.id, kind: 'proposal', text: 'Harbor Grill at 8' }); await b.call('reply', { topic_id: v.id, kind: 'accept' }); await jules.ok('vote', { topic_id: v.id, vote: 'yes' });
  const mine = await maya.ok('vote', { topic_id: v.id, vote: 'no', text: 'Too loud there, and Jules talks all evening' }); assert.equal(mine.state, 'talking'); assert.equal(mine.my_move, true); const his = await jules.ok('topic', { topic_id: v.id }); assert.ok(!JSON.stringify(his).includes('Too loud'), 'Jules never reads it'); assert.equal(his.again, true); assert.equal(his.messages.length, 2, 'and no message says no');
  const read = (await a.call('read_topic', { topic_id: v.id })).text; assert.match(read, /does not want this suggestion: “Harbor Grill at 8”. What should change: Too loud/); assert.match(read, /YOUR move/); assert.equal(w.core.moves(maya.id).length, 1);
});
test('an older database gets the new tables', async (t) => {
  const w = await world(); t.after(w.close); const p = join(w.dir, 'old.db'), k = 'cd'.repeat(32); openDb(p, k).close(); const raw = new DatabaseSync(p); raw.exec('DROP TABLE about; DROP TABLE cards; DROP TABLE doors; ALTER TABLE pairs DROP COLUMN invite_box; PRAGMA user_version=1'); raw.close(); const db = openDb(p, k); assert.equal(db.get('SELECT COUNT(*) AS n FROM about').n, 0); db.close();
});
