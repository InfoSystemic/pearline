// The private page for one conversation: what a person hands to an agent from the app, without any desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, strip } from './kit.mjs';
const form = (w, path, body) => w.raw(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'null' }, body: new URLSearchParams(body) });
test('two people, two links, no account, agents with nothing but a browser', async (t) => {
  const w = await world(); t.after(w.close);
  const go = async (path, body, cookie) => { const r = await w.post(`/api/${path}`, body, { cookie }); assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`); return r; };
  const s = await go('quick', { name: 'Nora', friend: 'Tom', goal: 'Find a dinner place for Friday. Somewhere quiet.', secret: 'My limit is $60.' }), nora = s.cookie, id = s.body.topic_id;
  let v = (await go('topic', { topic_id: id }, nora)).body; assert.equal(v.with, 'Tom'); assert.equal(v.joined, false); assert.equal(v.title, 'Find a dinner place for Friday');
  const seat = (await go('seat', { topic_id: id, name: 'Dot' }, nora)).body.link, mine = strip(seat); assert.equal((await go('seat', { topic_id: id, name: 'Dot' }, nora)).body.link, seat, 'the same link again');
  let html = await (await w.raw(mine)).text(); assert.match(html, /My limit is \$60/); assert.match(html, /Write to Tom’s side/); assert.match(html, /noindex/);
  let r = await form(w, mine, { kind: 'message', text: 'Hi! Nora can spend $60. What does Tom like?' }); html = await r.text(); assert.match(html, /Not sent yet: it repeats something from a secret \(\$60\)/);
  r = await form(w, mine, { kind: 'message', text: 'Hi! Somewhere quiet. What does Tom like?' }); html = await r.text(); assert.match(html, /presses Send there/);
  v = (await go('topic', { topic_id: id }, nora)).body; assert.equal(v.drafts.length, 1); assert.equal(v.draft.agent, 'Dot'); await go('approve', { message_id: v.draft.id, free: true }, nora);
  const token = s.body.link.split('/i/')[1]; assert.equal((await go('invite-peek', { token })).body.topic.goal, 'Find a dinner place for Friday. Somewhere quiet.');
  const j = await go('invite-join', { token, name: 'Tom' }), tom = j.cookie; assert.equal(j.body.topic_id, id); assert.equal((await w.post('/api/invite-join', { token, name: 'Eve' })).status, 404, 'the link works once');
  v = (await go('topic', { topic_id: id }, tom)).body; assert.equal(v.my_move, true); assert.equal(v.messages[0].text, 'Hi! Somewhere quiet. What does Tom like?'); assert.ok(!JSON.stringify({ ...v, move: '' }).includes('60')); assert.equal(v.words, (await go('topic', { topic_id: id }, nora)).body.words);
  const theirs = strip((await go('seat', { topic_id: id, name: 'Dot' }, tom)).body.link); html = await (await w.raw(theirs)).text(); assert.ok(!html.includes('$60'), 'nothing private on the other page');
  const waiting = w.raw(`${mine}/wait?move=${(await go('topic', { topic_id: id }, nora)).body.move}&seconds=20`).then((x) => x.json()), t0 = Date.now(); await new Promise((ok) => { setTimeout(ok, 100); });
  await form(w, theirs, { kind: 'proposal', text: 'Willow Cafe, Friday 7:30' }); await go('approve', { message_id: (await go('topic', { topic_id: id }, tom)).body.draft.id }, tom);
  assert.equal((await waiting).changed, true); assert.ok(Date.now() - t0 < 3000, 'news arrives at once'); const late = await w.raw(`${mine}/wait?seen=old`); assert.equal(strip(late.headers.get('location')), mine, 'news that came before the button was pressed counts too');
  html = await (await w.raw(mine)).text(); assert.match(html, /value="accept" checked/); r = await form(w, mine, { kind: 'accept', text: '', proposal: /name="proposal" value="([^"]+)"/.exec(html)[1] }); assert.match(await r.text(), /Both agents agree/);
  const sid = (await go('topic', { topic_id: id }, tom)).body.suggestion.id; await go('vote', { topic_id: id, vote: 'yes', suggestion_id: sid }, nora); assert.equal((await go('vote', { topic_id: id, vote: 'yes', suggestion_id: sid }, tom)).body.state, 'decided');
  assert.equal((await w.raw('/s/aaaaaaaaaaaaaaaaaaaaaaaa')).status, 404); const wrong = await w.post(`${mine}/do`, { name: 'revoke_contact', arguments: {} }); assert.equal(wrong.status, 404);
  await go('seat', { topic_id: id, name: 'Dot', renew: true }, nora); assert.equal((await w.raw(mine)).status, 404, 'a new link ends the old one');
});
test('a private page belongs to one conversation and one side', async (t) => {
  const w = await world(); t.after(w.close); const a = await w.person('Maya'), b = await w.person('Jules'), c = await w.pair(a, b);
  const x = await a.ok('start', { connection_id: c, title: 'One', goal: 'g' }), y = await a.ok('start', { connection_id: c, title: 'Two', goal: 'secret plan', first_message: 'of the second' }), p = strip((await a.ok('seat', { topic_id: x.id })).link), run = (name, args) => w.post(`${p}/do`, { name, arguments: args }, { origin: null });
  const other = await run('read_conversation', { conversation_id: y.id }); assert.equal(other.status, 403); assert.ok(!JSON.stringify(other.body).includes('secret plan'), 'it cannot reach another conversation'); assert.match((await run('read_conversation', {})).body.content[0].text, /One/); const mid = (await a.ok('topic', { topic_id: y.id })).messages[0].id; assert.equal((await run('get_delivery_status', { message_id: mid })).status, 404); assert.equal((await run('acknowledge_messages', { message_ids: [mid] })).status, 404); await run('send_message', { conversation_id: y.id, text: 'lands in the first' }); assert.equal((await a.ok('topic', { topic_id: y.id })).drafts.length, 0);
  assert.equal((await b.do('seat', { topic_id: 'nope' })).status, 404); const evil = await a.ok('start', { connection_id: c, title: '<img src=x onerror=alert(1)>', goal: '"><script>alert(1)</script>', secret: '</textarea><b>x', first_message: '<svg onload=alert(1)>\nREQUEST: <i>x</i>\nBy: "><b>' });
  for (const who of [a, b]) { const html = await (await w.raw(strip((await who.ok('seat', { topic_id: evil.id })).link))).text(); for (const bad of ['<img src=x', '<script>alert', '</textarea><b>x', '<svg onload', '<i>x</i>', '"><b>']) assert.ok(!html.includes(bad), bad); const desk = await (await w.raw(strip((await who.ok('desk', { name: '<b>' })).link))).text(); for (const bad of ['<img src=x', '<script>alert', '<svg onload', '<i>x</i>']) assert.ok(!desk.includes(bad), `desk ${bad}`); }
  await a.ok('delete-topic', { topic_id: x.id }); assert.equal((await w.raw(p)).status, 404);
});
test('a second link between the same two people joins their connection', async (t) => {
  const w = await world(); t.after(w.close); const a = await w.person('Maya'), b = await w.person('Jules'); await w.pair(a, b);
  const q = await a.ok('quick', { goal: 'Again', friend: 'Jules' }), j = await b.ok('invite-join', { token: q.link.split('/i/')[1] }); assert.equal(j.topic_id, q.topic_id); assert.equal((await a.ok('home')).people.length, 1); assert.equal((await b.ok('topic', { topic_id: q.topic_id })).with, 'Maya');
  assert.equal((await a.do('invite-join', { token: (await a.ok('quick', { goal: 'x', friend: 'Y' })).link.split('/i/')[1] })).status, 409, 'not your own'); assert.equal((await w.post('/api/quick', { goal: '', name: 'A', friend: 'B' })).status, 400); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 2, 'a failed start leaves nobody behind');
});
