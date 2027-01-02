// What somebody still has to do is brought up again until it is done: their agent is woken before the date, on the day and after it, in the morning where
// they live, once a day at most. The other side sees nothing of it. And no agent promises anything for its own person without their word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './kit.mjs';
const DAY = 86400e3, HOUR = 3600e3;
async function met(t) {
  const w = await world({ hooksPrivate: true }); t.after(w.close); const ruth = await w.person('Ruth'), leo = await w.person('Leo'), c = await w.pair(ruth, leo); for (const p of [ruth, leo]) await p.ok('pair-settings', { connection_id: c, free: true, starts: true });
  const dot = await ruth.agent('Dot'), hermes = await leo.agent('Hermes'), put = (who, changes, more = {}) => who.ok('update_sheet', { contact_id: c, changes, ...more });
  // Lets the clock run hour by hour and notes when this person's agent is woken.
  const until = async (who, end, step = HOUR) => { const out = []; let from = (await who.v1('GET', '/events?cursor=0&limit=200')).body.cursor; while (w.clock.t < end) { w.clock.t += step; w.core.sweep(); const r = (await who.v1('GET', `/events?cursor=${from}`)).body; from = r.cursor; for (const e of r.events) if (e.data.change === 'to_do_waiting') out.push(new Date(w.clock.t).toISOString().slice(0, 16)); } return out; };
  const said = async (who) => { const u = await who.ok('list_unread', {}); if (u.cursor) await who.ok('acknowledge_messages', { cursor: u.cursor }); return u.other_news.map((x) => x.text).filter((x) => x.startsWith('Bring this up')); };
  return { w, ruth, leo, c, dot, hermes, put, until, said };
}

test('before the date, on the day and after it, at nine in the morning where the person lives', async (t) => {
  const { w, leo, c, dot, hermes, put, until, said } = await met(t); await leo.ok('home', { tz: 'Asia/Makassar' }); const id = (await put(dot, [{ kind: 'to_do', text: 'Book the hotel', responsible: 'contact', due: '2027-01-20' }])).entries[0].entry_id; const yes = (await put(hermes, [{ entry_id: id, status: 'accepted' }])).entries[0]; assert.equal(yes.brought_up_again, '2027-01-13T01:00:00.000Z', 'nine in Bali');
  assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 13, 2)), ['2027-01-13T01:00']); const [first] = await said(hermes); assert.match(first, /^Bring this up with Leo now, in your own words: Still to do: “Book the hotel”, by 2027-01-20, in 7 days, with Ruth \(n_/); assert.match(first, /Do more than remind: say what the next step is/); assert.match(first, /remind_on if Leo wants to hear of it later/);
  assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 22)), ['2027-01-17T01:00', '2027-01-19T01:00', '2027-01-20T01:00', '2027-01-21T01:00']); assert.match((await said(hermes)).at(-1), /by 2027-01-20, 2 days ago/); const hers = JSON.stringify(await dot.ok('read_sheet', { contact_id: c })); assert.ok(!hers.includes('brought_up_again'), 'the other side sees nothing of it'); assert.deepEqual(await said(dot), []);
  await put(hermes, [{ entry_id: id, status: 'done' }]); assert.deepEqual(await until(hermes, Date.UTC(2027, 1, 20), 6 * HOUR), [], 'done is done'); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM reminders').n, 0);
});

test('everything at once, once a day at most, and what was settled in the meantime is left out', async (t) => {
  const { w, leo, dot, hermes, put, until, said } = await met(t); await leo.ok('home', { tz: 'America/Denver' }); const all = (await put(hermes, ['Book the hotel', 'Call the airline', 'Buy a present'].map((text) => ({ kind: 'to_do', text, responsible: 'your_side', status: 'accepted', due: '2027-01-08' })))).entries.map((e) => e.entry_id); assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 8, 17)), ['2027-01-05T16:00', '2027-01-07T16:00', '2027-01-08T16:00']);
  await put(hermes, [{ entry_id: all[1], status: 'done' }]); const last = (await said(hermes)).at(-1); assert.match(last, /Book the hotel/); assert.match(last, /Buy a present/); assert.ok(!last.includes('airline')); assert.match(last, /by 2027-01-08, today/); assert.ok(dot && w);
});

test('“remind me on Friday”: the person’s own day, and nobody else hears of it', async (t) => {
  const { w, leo, c, dot, hermes, put, until, said } = await met(t); await leo.ok('home', { tz: 'Asia/Bangkok' }); const id = (await put(hermes, [{ kind: 'to_do', text: 'Renew the passport', responsible: 'your_side', status: 'accepted' }])).entries[0].entry_id, seen = (await dot.ok('list_unread', {})).cursor; const r = await put(hermes, [{ entry_id: id, remind_on: '2027-01-15' }]); assert.equal(r.next, 'Noted for your side only. You are woken on that day.'); assert.equal(r.message_id, undefined); assert.equal((await dot.ok('list_unread', {})).cursor, seen, 'no message has left');
  assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 15, 3)), ['2027-01-15T02:00'], 'nothing before that day'); assert.equal((await said(hermes)).length, 1); await put(hermes, [{ entry_id: id, remind_on: '2027-01-16T18:30+07:00' }]); assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 16, 13), 30 * 60e3), ['2027-01-16T11:30'], 'to the minute, also on the day after another one');
  for (const [on, say] of [['tomorrow', /as a day, such as/], ['2026-01-01', /over already/], ['2029-01-01', /more than a year/], ['2027-13-01', /as a day/]]) { const x = await hermes.call('update_sheet', { contact_id: c, changes: [{ entry_id: id, remind_on: on }] }); assert.equal(x.bad, true, on); assert.match(x.text, say); } const theirs = (await put(hermes, [{ kind: 'to_do', text: 'Pick a date', responsible: 'contact' }])).entries[0].entry_id; assert.match((await hermes.call('update_sheet', { contact_id: c, changes: [{ entry_id: theirs, remind_on: '2027-02-01' }] })).text, /Only something this person has to do/); assert.ok(w);
});

test('what nobody has answered is asked again after one, three and seven days, and then left alone', async (t) => {
  const { ruth, leo, dot, hermes, c, put, until, said } = await met(t); await leo.ok('home', { tz: 'Europe/Berlin' }); await dot.ok('start_conversation', { contact_id: c, topic: 'The hotel', message: 'REQUEST: Please send the address of the hotel' }); const asked = (await put(dot, [{ kind: 'to_do', text: 'Book the train', responsible: 'contact' }])).entries[0].entry_id;
  assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 30), 2 * HOUR), ['2027-01-05T08:00', '2027-01-07T08:00', '2027-01-11T08:00'], 'three times, for both at once'); const text = (await said(hermes)).at(-1); assert.match(text, /Ruth’s side still waits for a yes or no: “Book the train”/); assert.match(text, /Ruth’s side asked on 2027-01-04, and it is still open: “Please send the address of the hotel” \(m_/);
  const u = await hermes.ok('list_unread', {}); await hermes.ok('update_request', { message_id: u.still_open[0].message_id, status: 'done' }); await put(hermes, [{ entry_id: asked, status: 'declined' }]); assert.ok(ruth);
});

test('what is still to settle comes back to the side whose turn it is', async (t) => {
  const { leo, ruth, dot, hermes, put, until, said } = await met(t); for (const p of [leo, ruth]) await p.ok('home', { tz: 'Europe/Berlin' }); const id = (await put(dot, [{ kind: 'to_settle', text: 'Where do we spend the summer?', your_view: 'By the sea' }])).entries[0].entry_id; assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 6, 9)), ['2027-01-06T08:00']); assert.match((await said(hermes))[0], /Still to settle with Ruth: “Where do we spend the summer\?” \(n_[a-z0-9]+\)\. Ruth’s side would like: “By the sea”\. Your side has not said anything yet\. It is your side’s turn: find out what your person wants, and propose something that suits both/); assert.deepEqual(await said(dot), []);
  await put(hermes, [{ entry_id: id, your_view: 'In the mountains' }]); assert.deepEqual(await until(dot, Date.UTC(2027, 0, 8, 9)), ['2027-01-08T08:00'], 'now it is her turn'); assert.match((await said(dot))[0], /Leo’s side would like: “In the mountains”\. Your side said: “By the sea”/); assert.deepEqual(await said(hermes), []);
});

test('an agent cannot promise for its own person either: without their yes it is asked of them', async (t) => {
  const { ruth, dot, hermes, c, put, said } = await met(t), r = await put(dot, [{ kind: 'to_do', text: 'Book the flights', responsible: 'your_side' }]), e = r.entries[0]; assert.deepEqual([e.status, e.waits_for, e.promised], ['asked', 'your_side', undefined]); const his = (await hermes.ok('read_sheet', { contact_id: c })).sheets[0].to_do[0]; assert.deepEqual([his.status, his.waits_for, his.responsible], ['asked', 'contact', 'contact']); assert.match(JSON.stringify(await hermes.ok('list_unread', {})), /For Ruth, who has not said yes yet: Book the flights/);
  const u = await dot.ok('list_unread', {}); assert.match(u.other_news.find((x) => /flights/.test(x.text)).text, /still without a yes or no from Ruth: “Book the flights”\. Put it to Ruth now, with a suggestion how to get it done/); assert.match(u.note, /Do not leave it at a confirmation/); const need = (await ruth.ok('home')).needs.find((n) => n.kind === 'sheet'); assert.equal(need.asks[0].text, 'Book the flights'); await ruth.ok('sheet-change', { connection_id: c, changes: [{ id: e.entry_id, state: 'accepted' }] }); assert.equal((await dot.ok('read_sheet', { contact_id: c })).sheets[0].to_do[0].promised, 'in_person'); assert.deepEqual(await said(dot), []);
});

test('the event goes to the platform of the agent; whoever hears of messages only is told how to hear of this', async (t) => {
  const { w, leo, dot, hermes, put } = await met(t), p = await w.platform(), sub = (name) => hermes.rpc('events/subscribe', { name, arguments: {}, delivery: { mode: 'webhook', url: p.url, secret: p.secret } }); await sub('message.created'); await put(dot, [{ kind: 'to_do', text: 'Book the hotel', responsible: 'contact' }]); await p.until(1); assert.match((await hermes.ok('list_unread', {})).note, /subscribe to status\.changed as well/); await sub('status.changed'); assert.ok(!/status\.changed/.test((await hermes.ok('list_unread', {})).note));
  w.clock.t += DAY + HOUR; w.core.sweep(); const e = (await p.until(2))[1].body; assert.equal(e.name, 'status.changed'); assert.equal(e.data.change, 'to_do_waiting'); assert.ok(!JSON.stringify(e).includes('hotel'), 'an event holds no text'); assert.ok(leo);
});

test('it can be switched off, and it is silent for somebody who is muted or gone', async (t) => {
  const { w, leo, ruth, c, hermes, put, until } = await met(t), id = (await put(hermes, [{ kind: 'to_do', text: 'Water the plants', responsible: 'your_side', status: 'accepted' }])).entries[0].entry_id; assert.deepEqual(await leo.ok('remind', { on: false }), { on: false }); assert.deepEqual(await until(hermes, Date.UTC(2027, 0, 20), 6 * HOUR), []); await put(hermes, [{ entry_id: id, remind_on: '2027-01-22' }]); assert.equal((await until(hermes, Date.UTC(2027, 0, 23))).length, 1, 'a day the person has named counts in any case');
  await leo.ok('remind', { on: true }); await leo.ok('mute', { connection_id: c, muted: true }); assert.deepEqual(await until(hermes, Date.UTC(2027, 1, 20), 6 * HOUR), []); await leo.ok('mute', { connection_id: c, muted: false }); await put(hermes, [{ entry_id: id, text: 'Water all the plants' }]); await ruth.ok('end-person', { connection_id: c }); assert.deepEqual(await until(hermes, Date.UTC(2027, 2, 20), 6 * HOUR), []); assert.ok(w);
});
