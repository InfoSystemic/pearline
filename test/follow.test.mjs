// Nothing that waits for a person is forgotten, and nothing stands there twice. Everybody and everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './kit.mjs';
import { within } from '../src/guard.mjs';
const HOUR = 3600e3, DAY = 24 * HOUR;
async function met(t, { free = true } = {}) {
  const w = await world({ hooksPrivate: true }); t.after(w.close); const nora = await w.person('Nora'), ben = await w.person('Ben'), c = await w.pair(nora, ben); for (const p of [nora, ben]) { await p.ok('pair-settings', { connection_id: c, free: true, starts: true }); await p.ok('home', { tz: 'Asia/Bangkok' }); }
  if (!free) await ben.ok('pair-settings', { connection_id: c, free: false, starts: false });
  const dot = await nora.agent('Dot'), helper = await ben.agent('Helper'), say = (topic, message, more = {}) => dot.ok('start_conversation', { contact_id: c, topic, message, ...more });
  const agree = async (id, proposal, more = {}, from = dot, to = helper) => { const q = await from.ok('create_proposal', { conversation_id: id, proposal, ...more }); await to.ok('accept_proposal', { conversation_id: id, proposal_id: q.message_ids[0] }); return q; }, sheet = async (who = helper) => (await who.ok('read_sheet', { contact_id: c })).sheets[0], list = async (who = helper) => { const s = await who.ok('get_action_summary', {}); return [...s.now, ...s.next]; };
  /** Two weeks in which nobody does anything: on which days is this person's agent woken to bring something up, and what does it hear the first time? */
  const quiet = async (who, days = 14) => { const u = await who.ok('list_unread', {}); if (u.cursor) await who.ok('acknowledge_messages', { cursor: u.cursor, handled: true }); const on = []; let text = ''; for (let h = 1; h <= days * 24; h += 1) { w.clock.t += HOUR; w.core.sweep(); if (h % 6) continue; const x = (await who.ok('list_unread', {})).other_news.find((y) => /^Bring this up/.test(y.text)); if (x) { on.push(Math.floor(h / 24)); text ||= x.text; const c2 = (await who.ok('list_unread', {})).cursor; if (c2) await who.ok('acknowledge_messages', { cursor: c2, handled: true }); } } return { on, text }; };
  return { w, nora, ben, c, dot, helper, say, agree, sheet, list, quiet };
}

test('what only a person can move on comes back after one, three, seven and fourteen days, whatever it is', async (t) => {
  const kinds = {
    'a yes or no': [/Only a yes or no is missing.*split everything.*Their page for it: http/s, async ({ nora, say, agree }) => { const d = await say('Costs', 'FYI: about the costs'); await agree(d.conversation_id, 'We split everything in half.'); await nora.ok('vote', { topic_id: d.conversation_id, vote: 'yes' }); }],
    'a proposal': [/Nora’s side proposed this.*nobody has answered.*split everything/s, async ({ dot, say }) => { const d = await say('Costs', 'FYI: about the costs'); await dot.ok('create_proposal', { conversation_id: d.conversation_id, proposal: 'We split everything in half.' }); }],
    'a message to send': [/has not gone out.*Ben pays the gas.*Their page for it: http/s, async ({ ben, helper, say }) => { const d = await say('Costs', 'FYI: about the costs'); await ben.ok('free', { topic_id: d.conversation_id, free: false }); await helper.ok('send_message', { conversation_id: d.conversation_id, text: 'Ben pays the gas.' }); }],
    'a question of the own agent': [/You asked your person something.*How much would you pay/s, async ({ helper, say }) => { const d = await say('Costs', 'FYI: about the costs'); await helper.ok('request_human_decision', { conversation_id: d.conversation_id, question: 'How much would you pay?' }); }],
    'a talk of the two': [/the two people have to talk about this themselves/, async ({ dot, say }) => { const d = await say('Costs', 'FYI: about the costs'); await dot.ok('send_message', { conversation_id: d.conversation_id, text: 'The two should talk about this themselves.', kind: 'needs_people' }); }],
  };
  await Promise.all(Object.entries(kinds).map(async ([name, [words, make]]) => { const x = await met(t); await make(x); const r = await x.quiet(x.helper); assert.deepEqual(r.on.slice(0, 3), [0, 2, 6], name); assert.match(r.text, words, name); assert.equal((await x.list()).length >= 1, true, `${name}: still on the list`); }));
});

test('a conversation an agent prepared waits on the list, and comes back; an agreement in question too', async (t) => {
  const a = await met(t, { free: false }); await a.helper.ok('start_conversation', { contact_id: a.c, topic: 'The garden', message: 'Shall we plant tomatoes?' }); assert.deepEqual((await a.list()).map((x) => [x.what, x.text]), [['approve_conversation', 'The garden']]); const r = await a.quiet(a.helper, 4); assert.deepEqual(r.on, [0, 2]); assert.match(r.text, /You prepared a conversation with Nora/);
  const b = await met(t), d = await b.say('Costs', 'FYI: about the costs'); await b.agree(d.conversation_id, 'We split everything in half.'); for (const p of [b.nora, b.ben]) await p.ok('vote', { topic_id: d.conversation_id, vote: 'yes' }); const e = (await b.sheet()).agreements[0]; await b.nora.ok('sheet-stand', { connection_id: b.c, entry_id: e.entry_id, yes: false }); const q = await b.quiet(b.helper, 8); assert.deepEqual(q.on, [0, 2, 6]); assert.match(q.text, /Nora no longer stands by this agreement, since .*We split everything in half/); const own = await b.dot.ok('list_unread', {}); assert.ok(!own.other_news.some((x) => /no longer stands/.test(x.text)), 'the one who said it is not told');
});

test('it stops as soon as it is settled, and something new begins anew', async (t) => {
  const { w, nora, ben, dot, helper, say, agree, quiet } = await met(t), d = await say('Costs', 'FYI: about the costs'), id = d.conversation_id; await agree(id, 'We split everything in half.'); await nora.ok('vote', { topic_id: id, vote: 'yes' }); const count = () => w.db.all("SELECT person_id, ref FROM reminders WHERE ref LIKE 't%:%'").length; assert.equal(count(), 1, 'Ben only: Nora has answered');
  w.clock.t += 2 * DAY; w.core.sweep(); const q = await helper.ok('create_proposal', { conversation_id: id, proposal: 'Nora pays the rent, Ben everything else.', replaces_pending: true }), ref = w.db.all("SELECT ref, n FROM reminders WHERE ref LIKE 't%:%'"); assert.deepEqual(ref.map((x) => [x.ref.split(':')[1], x.n]), [['proposal', 0]], 'another proposal: it is for Nora now, from the beginning'); await dot.ok('accept_proposal', { conversation_id: id, proposal_id: q.message_ids[0] }); for (const p of [nora, ben]) await p.ok('vote', { topic_id: id, vote: 'yes' }); assert.equal(count(), 0); assert.deepEqual((await quiet(helper, 8)).on, []);
});

test('the regular look says it too, and never with a way into the account', async (t) => {
  const { w, nora, ben, c, helper, say, agree } = await met(t), d = await say('Costs', 'FYI: about the costs'), id = d.conversation_id; await agree(id, 'We split everything in half.'); await nora.ok('vote', { topic_id: id, vote: 'yes' }); const a = (await ben.ok('look')).address, read = async () => (await fetch(a.replace(w.config.base, w.url))).text(); await read(); w.clock.t += DAY; w.core.sweep(); const text = await read();
  assert.match(text, /Only a yes or no is missing/); assert.match(text, new RegExp(`/app/t/${id}`)); assert.doesNotMatch(text, /\/l\/[a-z0-9]{5}-/, 'no code that signs somebody in'); assert.ok(c && helper);
});

test('what was asked for, and is agreed on then, is one entry', async (t) => {
  const { w, nora, ben, dot, helper, say, agree, sheet, list } = await met(t), d = await say('Saturday', 'If so, please bring a dessert or a salad', { kind: 'request', due: '2027-01-09' }), id = d.conversation_id, was = (await sheet()).to_do[0]; await helper.ok('send_message', { conversation_id: id, text: 'Ben comes gladly.' });
  const q = await agree(id, 'We cook on Saturday at six, at Nora’s.', { to_do: [{ text: 'Bring a dessert or a salad', responsible: 'contact' }, { text: 'Buy the vegetables', responsible: 'your_side', due: '2027-01-09' }] }); const text = (await dot.ok('read_conversation', { conversation_id: id })).messages.find((m) => m.message_id === q.message_ids[0]).text; assert.match(text, /Ben: Bring a dessert or a salad, by 2027-01-09/, 'the date that was asked for stays, and both see it'); assert.doesNotMatch(text, /instead of/);
  const open = await list(); assert.deepEqual(open.map((x) => x.what), ['say_yes_or_no'], 'while it waits for a yes, the request is not asked for a second time'); assert.equal(open[0].due, '2027-01-09'); assert.ok(!(await ben.ok('home')).needs.some((n) => n.kind === 'sheet')); for (const p of [nora, ben]) await p.ok('vote', { topic_id: id, vote: 'yes' });
  const s = await sheet(); assert.deepEqual(s.to_do.map((e) => [e.text, e.status]).sort(), [['Bring a dessert or a salad', 'open'], ['Buy the vegetables', 'open']]); const now = s.to_do.find((e) => /dessert/.test(e.text)); assert.equal(now.entry_id, was.entry_id, 'the same entry, with its history'); assert.equal(now.from_message.message_id, was.from_message.message_id); assert.equal(now.due, '2027-01-09');
  await helper.ok('update_sheet', { contact_id: s.contact_id, changes: [{ entry_id: now.entry_id, status: 'done' }] }); assert.equal((await dot.ok('read_conversation', { conversation_id: id })).messages.find((m) => m.message_id === was.from_message.message_id).request_status, 'done', 'and the request in the conversation is done with it'); assert.ok(w);
});

test('an agent can say which request it is; what nobody has named stays open, and both agents are asked about it', async (t) => {
  const { nora, ben, dot, helper, say, agree, sheet } = await met(t), a = await say('The trip', 'Could Ben please check whether the hotel has a lift?', { kind: 'request', urgent: true }), id = a.conversation_id, b = await dot.ok('send_message', { conversation_id: id, text: 'Please find a car for the three days', kind: 'request' }), [lift, car] = [a, b].map((x) => x.message_ids[0]);
  assert.match((await dot.call('create_proposal', { conversation_id: id, proposal: 'x', to_do: [{ text: 'y', responsible: 'contact', supersedes: 'm_unknown' }] })).text, /is not open anymore/); const q = await agree(id, 'We go in May, by train.', { to_do: [{ text: 'Call the hotel about the lift', responsible: 'contact', due: '2027-01-20', supersedes: lift }] }); assert.match((await dot.ok('read_conversation', { conversation_id: id })).messages.find((m) => m.message_id === q.message_ids[0]).text, /Ben: Call the hotel about the lift, by 2027-01-20 \(instead of: “Could Ben please check whether the hotel has a lift\?”\)/);
  for (const p of [nora, ben]) await p.ok('vote', { topic_id: id, vote: 'yes' }); const s = await sheet(); assert.deepEqual(s.to_do.map((e) => [e.text, e.status, e.from_message?.message_id]), [['Call the hotel about the lift', 'open', lift], ['Please find a car for the three days', 'asked', car]]); for (const who of [dot, helper]) { const news = (await who.ok('list_unread', {})).other_news.find((x) => /^Both people said yes/.test(x.text)); assert.match(news.text, /Still open from this conversation: “Please find a car for the three days” \(n_/); assert.doesNotMatch(news.text, /lift/); }
});

test('two things that only look alike stay two things', () => {
  for (const [a, b] of [['If so, please bring a dessert or a salad.', 'Bring a dessert or a salad'], ['Could Ben find a hotel for May 14 to 17?', 'Find a hotel for May 14 to 17'], ['Please walk the dog on Sunday', 'Walk the dog on Sunday']]) assert.ok(within(a, b, 'Ben'), a);
  for (const [a, b] of [['Book the flight for Dad', 'Book the flight for Mom'], ['Pay the water bill', 'Pay the electricity bill'], ['Send Nora 300 euros for January', 'Send Nora 300 euros for February'], ['Send Nora 300 euros', 'Send Nora 400 euros'], ['Book the hotel and ask about parking', 'Book the hotel'], ['Please book the flight by Friday', 'Book the flight by Monday'], ['Call them', 'Call the landlord'], ['จองโรงแรมให้พ่อ', 'จองโรงแรมให้แม่'], ['Book the flight for Ben', 'Book the flight for Nora']]) assert.ok(!within(a, b, 'Ben'), `${a} / ${b}`);
  assert.ok(within('จองโรงแรมให้พ่อ', 'จองโรงแรมให้พ่อ'));
});

test('the time zone comes from ChatGPT’s hint, if nobody has said one; nothing else of the place is kept', async (t) => {
  const { w, ben, helper } = await met(t), zone = () => w.db.get('SELECT tz FROM people WHERE id=?', ben.id).tz, call = (where) => helper.rpc('tools/call', { name: 'get_profile', arguments: {}, _meta: { 'openai/userLocation': where } }); const place = { city: 'Ubud', region: 'Bali', country: 'ID', timezone: 'Asia/Makassar', latitude: '-8.50', longitude: '115.26' };
  await call(place); assert.equal(zone(), 'Asia/Bangkok', 'what the own browser has said counts more'); w.db.run('UPDATE people SET tz=NULL WHERE id=?', ben.id); let c = await helper.ok('check_connection', {}); assert.equal(c.time_zone, undefined); for (const bad of [{ timezone: 'Mars/Base' }, { timezone: 7 }, 'Bali', null]) await call(bad); assert.equal(zone(), null);
  await call(place); assert.equal(zone(), 'Asia/Makassar'); c = await helper.ok('check_connection', {}); assert.equal(c.time_zone, 'Asia/Makassar'); await call({ ...place, timezone: 'America/Denver' }); assert.equal(zone(), 'Asia/Makassar', 'a second hint does not move anybody'); await helper.ok('set_availability', { timezone: 'America/Denver' }); assert.equal(zone(), 'America/Denver', 'their own word does');
  const all = JSON.stringify(['people', 'events', 'agents', 'audit'].map((x) => w.db.all(`SELECT * FROM ${x}`))); assert.doesNotMatch(all, /Ubud|Bali|115\.26/);
});

test('without a time zone the agent is asked for it, once and in the place where it matters', async (t) => {
  const { w, c, ben, helper, say } = await met(t); w.db.run('UPDATE people SET tz=NULL WHERE id=?', ben.id); await say('Ladder', 'Please bring back the ladder', { kind: 'request' }); const u = await helper.ok('list_unread', {}); await helper.ok('acknowledge_messages', { cursor: u.cursor }); w.clock.t += 2 * DAY; w.core.sweep(); const text = (await helper.ok('list_unread', {})).other_news.find((x) => /^Bring this up/.test(x.text)).text; assert.match(text, /does not know where Ben lives.*set_availability/); assert.ok(c);
});

test('what can wait comes together: seven open things in four weeks do not wake an agent on fifteen days', async (t) => {
  const { w, ben, say } = await met(t), things = { 1: ['Ladder', 'REQUEST: Please bring back the ladder'], 9: ['Sea', 'QUESTION: Do you like the sea?'], 27: ['Visa', 'REQUEST: Please send the visa form\nBy: 2027-01-15'], 40: ['Dog', 'DECISION: Shall we get a dog?'], 52: ['Flat', 'REQUEST: Please look at the two flats'], 75: ['Car', 'QUESTION: Who takes the car to the garage?'], 100: ['Keys', 'REQUEST: Please copy the keys'] }, at = new Set(); let last = 0, n = 0;
  for (let h = 0; h < 28 * 24; h += 1) { w.clock.t += HOUR; if (things[h]) await say(...things[h]); w.core.sweep(); for (const e of w.db.all('SELECT rowid AS n, detail, at FROM events WHERE person_id=? AND rowid>? ORDER BY rowid', ben.id, last)) { last = e.n; if (e.detail === 'todo') { n += 1; at.add(new Date(e.at + 7 * HOUR).getUTCHours()); } } }
  assert.ok(n <= 11, `woken ${n} times`); assert.ok(n >= 6, `only ${n} times`); assert.deepEqual([...at], [9], 'always at nine in the morning where Ben lives');
});
