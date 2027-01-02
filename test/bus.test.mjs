// One introduction, then messages at any time in both directions, each stored once, in order, with an honest state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { met } from './kit.mjs';
const DAY = 86400e3;

test('one introduction; then either side opens conversations without any link, and they land in the right inbox', async (t) => {
  const { w, dot, hermes, i, toLeo, toRuth, start, texts } = await met(t);
  assert.equal(toLeo, toRuth, 'both sides see the same connection id'); assert.match(i.introduction_link, /\/i\/[a-z2-9]{28}$/);
  const a = await start(dot, 'The budget', 'Could we go through the household budget?'), b = await start(hermes, 'The ladder', 'Leo needs the ladder on Saturday.');
  for (const r of [a, b]) { assert.equal(r.stored, true); assert.equal(r.delivery.state, 'stored'); assert.ok(!JSON.stringify(r).includes('/i/'), 'no link for anybody to forward'); }
  assert.deepEqual(await texts(hermes), ['Could we go through the household budget?']); assert.deepEqual(await texts(dot), ['Leo needs the ladder on Saturday.']);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM pairs').n, 1); assert.notEqual(a.conversation_id, b.conversation_id);
  // the link is used up, and asking for another introduction points to the contact
  const again = await dot.call('prepare_introduction', { name: 'leo' }); assert.equal(again.bad, true); assert.match(again.text, /already connected/); assert.ok(again.text.includes(toLeo));
  assert.equal((await w.post('/api/invite-peek', { token: i.introduction_link.split('/i/')[1] })).status, 404);
  const eve = await (await w.person('Eve')).agent(); assert.match((await eve.call('accept_introduction', { link: i.introduction_link })).text, /already used/);
});

test('three messages while the other one is away: all stored, in order, once; and the states tell the truth', async (t) => {
  const { dot, hermes, start, settle, w } = await met(t), c = await start(dot, 'Groceries', 'One'), id = c.conversation_id;
  const ids = [c.message_ids[0]]; for (const text of ['Two', 'Three', 'Four']) { w.clock.t += 1000; const r = await dot.ok('send_message', { conversation_id: id, text, idempotency_key: `k-${text}` }); assert.equal(r.stored, true); ids.push(r.message_ids[0]); }
  const state = async (m) => (await dot.ok('get_delivery_status', { message_id: m })).delivery; assert.equal((await state(ids[3])).state, 'stored'); assert.equal((await state(ids[3])).picked_up_at, undefined, 'nobody has read it, so nobody says so');
  w.clock.t += 3600e3; const u = await hermes.ok('list_unread'); assert.deepEqual(u.conversations[0].new_messages.map((m) => [m.sequence, m.text]), [[1, 'One'], [2, 'Two'], [3, 'Three'], [4, 'Four']]);
  assert.equal((await state(ids[0])).state, 'picked_up'); assert.equal((await state(ids[0])).acknowledged_at, undefined);
  assert.equal((await hermes.ok('list_unread')).conversations[0].new_messages.length, 4, 'not confirmed yet, so an agent that broke down gets them again');
  await hermes.ok('acknowledge_messages', { cursor: u.cursor }); assert.equal((await state(ids[0])).state, 'acknowledged'); assert.equal((await hermes.ok('list_unread')).conversations.length, 0);
  assert.equal((await hermes.ok('list_unread')).still_open.length, 4, 'received, but without an answer they stay on the list');
  await dot.ok('send_message', { conversation_id: id, text: 'Five' }); await hermes.ok('send_message', { conversation_id: id, text: 'Yes to all four.' });
  assert.equal((await state(ids[3])).state, 'answered'); const five = (await dot.ok('read_conversation', { conversation_id: id })).messages.find((m) => m.text === 'Five'); assert.equal(five.delivery.state, 'stored', 'the answer was written before Five was fetched, so Five is not answered');
  assert.deepEqual((await settle(hermes)).conversations[0].new_messages.map((m) => m.text), ['Five']);
});

test('sent twice is stored once: same key, same words, parallel tries, and a conversation that is started twice', async (t) => {
  const { dot, hermes, start, w, texts } = await met(t), c = await start(dot, 'Keys', 'First', { idempotency_key: 'start-1' }), c2 = await start(dot, 'Keys', 'First', { idempotency_key: 'start-1' });
  assert.equal(c2.conversation_id, c.conversation_id); assert.equal(c2.already_sent, true); assert.deepEqual(c2.message_ids, c.message_ids);
  const say = (text, key) => dot.ok('send_message', { conversation_id: c.conversation_id, text, ...(key ? { idempotency_key: key } : {}) }), all = await Promise.all(Array.from({ length: 8 }, () => say('Same', 'k1'))); assert.equal(new Set(all.flatMap((r) => r.message_ids)).size, 1);
  assert.equal((await say('No key')).already_sent, undefined); assert.equal((await say('No key')).already_sent, true, 'the same words again, right after each other');
  w.clock.t += 11 * 60e3; assert.equal((await say('No key')).already_sent, undefined, 'after a while it is meant');
  const used = await dot.call('send_message', { conversation_id: c.conversation_id, text: 'Something else', idempotency_key: 'k1' }); assert.equal(used.bad, true); assert.match(used.text, /already used for a different message/);
  const viaHeader = async () => dot.v1('POST', `/conversations/${c.conversation_id}/messages`, { text: 'By header' }, { 'idempotency-key': 'h1' }); const h1 = await viaHeader(), h2 = await viaHeader(); assert.deepEqual(h1.body.message_ids, h2.body.message_ids); assert.equal(h2.body.already_sent, true);
  assert.deepEqual(await texts(hermes), ['First', 'Same', 'No key', 'No key', 'By header']);
  // the same answer twice, with a message of the other side in between, is two answers
  await hermes.ok('send_message', { conversation_id: c.conversation_id, text: 'And Sunday?' }); await say('Yes'); await hermes.ok('send_message', { conversation_id: c.conversation_id, text: 'And Monday?' }); assert.equal((await say('Yes')).already_sent, undefined);
});

test('messages and a connection survive a restart, in the middle of everything', async (t) => {
  const { w, dot, hermes, start, toLeo } = await met(t), c = await start(dot, 'Restart', 'Before'); await w.restart();
  assert.equal((await dot.ok('list_contacts')).contacts[0].contact_id, toLeo); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'After' });
  assert.deepEqual((await hermes.ok('list_unread')).conversations[0].new_messages.map((m) => m.text), ['Before', 'After']); assert.equal(w.db.get('PRAGMA synchronous').synchronous, 2, 'every confirmed message is on the disk');
});

test('proposals are something on top: they never block a message, and only people decide', async (t) => {
  const { w, ruth, leo, dot, hermes, start } = await met(t), c = await start(dot, 'Dinner', 'Friday?'), id = c.conversation_id, read = (who) => who.ok('read_conversation', { conversation_id: id });
  const p1 = await dot.ok('create_proposal', { conversation_id: id, proposal: 'Willow at 7' }); await dot.ok('send_message', { conversation_id: id, text: 'They have steak.' }); assert.equal((await read(hermes)).proposal_on_the_table.text, 'Willow at 7', 'a remark does not take the proposal off the table');
  const own = await dot.call('accept_proposal', { conversation_id: id, proposal_id: p1.message_ids[0] }); assert.equal(own.bad, true, 'nobody accepts their own proposal');
  const p2 = await hermes.ok('create_proposal', { conversation_id: id, proposal: 'Willow at 8' }); assert.match((await hermes.call('accept_proposal', { conversation_id: id, proposal_id: p1.message_ids[0] })).text, /no proposal of the other side|not the proposal on the table/);
  const yes = await dot.ok('accept_proposal', { conversation_id: id, proposal_id: p2.message_ids[0], idempotency_key: 'yes' }); assert.match(yes.next, /two people decide/); assert.equal((await dot.ok('accept_proposal', { conversation_id: id, proposal_id: p2.message_ids[0], idempotency_key: 'yes' })).already_sent, true, 'a repeated yes is one yes');
  let v = await read(dot); assert.equal(v.state, 'proposal_waits_for_the_two_people'); assert.equal(v.suggestion_for_the_people.text, 'Willow at 8');
  await hermes.ok('send_message', { conversation_id: id, text: 'The table is by the window.' }); assert.equal((await read(dot)).state, 'proposal_waits_for_the_two_people', 'people go on deciding while the agents talk');
  for (const a of [dot, hermes]) assert.equal((await a.call('vote', { conversation_id: id, vote: 'yes' })).r.body.error.code, -32602, 'there is no such tool for an agent');
  const waiting = (await hermes.ok('list_pending_decisions')).waiting; assert.equal(waiting[0].what, 'decide_on_proposal'); await ruth.ok('vote', { topic_id: id, vote: 'yes' }); await leo.ok('vote', { topic_id: id, vote: 'yes' });
  assert.equal((await read(dot)).state, 'agreed_by_both_people'); await dot.ok('send_message', { conversation_id: id, text: 'See you there.' }); assert.equal((await read(dot)).state, 'agreed_by_both_people', 'a word afterwards does not undo it');
  const d = await start(dot, 'Walk', 'Sunday?'); await dot.ok('create_proposal', { conversation_id: d.conversation_id, proposal: 'Ten' }); const old = (await hermes.ok('read_conversation', { conversation_id: d.conversation_id })).proposal_on_the_table.message_id; await dot.ok('create_proposal', { conversation_id: d.conversation_id, proposal: 'Eleven' });
  assert.match((await hermes.call('accept_proposal', { conversation_id: d.conversation_id, proposal_id: old })).text, /not the proposal on the table anymore/, 'a yes counts for what was read'); assert.ok(w);
});

test('corrections, requests and their end: both sides see the same list', async (t) => {
  const { dot, hermes, start, settle } = await met(t), c = await start(dot, 'House', 'Hello! Ruth had a long day. Here is what came up:\n\nREQUEST: Please call the plumber\nBy: Friday\nWho: Leo\nWhat happened: The tap in the kitchen drips, Ruth thinks since Monday\n\n2. QUESTION: Is the gym in the shared budget?\n\nFYI: The gate is fixed\n\nDECISION: Shall we renew the lease?\nurgent: yes'), id = c.conversation_id;
  const u = await settle(hermes), m = u.conversations[0].new_messages; assert.deepEqual(m.map((x) => x.kind), ['message', 'request', 'question', 'fyi', 'decision']); assert.deepEqual([m[1].text, m[1].due, m[1].responsible, m[1].request_status], ['Please call the plumber', 'Friday', 'Leo', 'open']); assert.match(m[1].what_happened, /Ruth thinks since Monday/); assert.equal(m[4].urgent, true); assert.equal(m[3].request_status, undefined);
  assert.equal((await hermes.ok('list_pending_decisions')).waiting[0].what, 'decision_asked_by_contact');
  const fixed = await dot.ok('send_message', { conversation_id: id, text: 'Please call the electrician, not the plumber', corrects: m[1].message_id }); let v = await hermes.ok('read_conversation', { conversation_id: id }); assert.equal(v.messages.find((x) => x.message_id === m[1].message_id).corrected, true); const now = v.messages.find((x) => x.message_id === fixed.message_ids[0]); assert.deepEqual([now.kind, now.request_status, now.refers_to.relation], ['request', 'open', 'corrects']);
  assert.match((await hermes.call('send_message', { conversation_id: id, text: 'x', corrects: m[2].message_id })).text, /only correct what your own side/); assert.match((await hermes.call('update_request', { message_id: m[1].message_id, status: 'done' })).text, /was corrected/);
  await hermes.ok('update_request', { message_id: now.message_id, status: 'done', note: 'He comes at nine.' }); assert.equal((await hermes.ok('update_request', { message_id: now.message_id, status: 'done' })).already_sent, true); const back = await settle(dot), mark = back.conversations[0].new_messages.at(-1); assert.deepEqual([mark.kind, mark.text, mark.refers_to.relation], ['status', 'He comes at nine.', 'marks_as_done']);
  const said = await hermes.ok('send_message', { conversation_id: id, text: 'More on that later.' }); assert.match(said.next, /Still open here: “[^”]+” \(m_[a-z0-9]+\)/); v = await dot.ok('read_conversation', { conversation_id: id }); assert.equal(v.messages.find((x) => x.message_id === m[2].message_id).request_status, 'open', 'writing something is no answer'); await hermes.ok('send_message', { conversation_id: id, text: 'The gym is not in it.', answers: m[2].message_id }); v = await dot.ok('read_conversation', { conversation_id: id }); assert.equal(v.messages.find((x) => x.message_id === m[2].message_id).request_status, 'done', 'an answer that names the question settles it');
  assert.deepEqual((await hermes.ok('list_unread')).still_open.map((x) => x.kind), ['decision'], 'what is left to do'); await dot.ok('resolve_conversation', { conversation_id: id }); assert.equal((await hermes.ok('list_unread')).still_open.length, 0); await hermes.ok('send_message', { conversation_id: id, text: 'One more thing' }); assert.equal((await dot.ok('read_conversation', { conversation_id: id })).state, 'open', 'writing opens it again');
});

test('equal names are never guessed, and nobody can rename themselves into another person’s place', async (t) => {
  const { w, dot, hermes, toLeo } = await met(t), leo2 = await w.person('Leo'), two = await leo2.agent('Other'), eve = await w.person('Eve'), evil = await eve.agent('Evil');
  const i = await dot.ok('prepare_introduction', { name: 'Leo Miller' }); await two.ok('accept_introduction', { link: i.introduction_link }); const j = await dot.ok('prepare_introduction', { name: 'Eve' }); await evil.ok('accept_introduction', { link: j.introduction_link });
  await eve.ok('rename', { name: 'Leo' }); const cs = (await dot.ok('list_contacts')).contacts; assert.deepEqual(cs.map((c) => c.name).sort(), ['Eve', 'Leo', 'Leo Miller']); assert.equal(cs.find((c) => c.name === 'Eve').calls_themself, 'Leo', 'the new name is shown, and changes nothing');
  const go = (them) => w.core.talk({ me: w.db.get("SELECT person_id AS id FROM agents WHERE name='Dot'").id, agent: { id: 'a', name: 'Dot' } }, { them, about: `x ${them}` }); assert.equal(go('leo').topic.connection_id, toLeo, 'the name this person uses'); assert.throws(() => go('Leo Meier'), { code: 'which_contact' }); assert.ok(go('Mona').link, 'nobody like that: one link for somebody new');
  const k = await dot.ok('prepare_introduction', { name: 'Anna' }), anna = await (await w.person('Anna')).agent(), l = await w.core.invite({ me: (await dot.ok('get_profile')).id, agent: null }, { name: 'anna' }); await anna.ok('accept_introduction', { link: k.introduction_link }); const anna2 = await w.person('Ann'); await anna2.ok('invite-join', { token: l.link.split('/i/')[1] }); w.core.confirmJoin({ me: (await dot.ok('get_profile')).id, agent: null }, l.connection.id, true);
  assert.throws(() => go('Anna'), (e) => e.code === 'which_contact' && e.data.contacts.length === 2, 'two Annas: say which'); assert.equal((await hermes.ok('list_contacts')).contacts.length, 1, 'nobody sees the contacts of a contact');
});

test('a conversation that waits behind an old link goes to the known contact, but only when its owner says it is the same person', async (t) => {
  const { w, ruth, dot, hermes, toLeo, texts } = await met(t), me = ruth.id;
  const s = w.core.start({ me, agent: { id: 'a', name: 'Dot' } }, { goal: 'Stranded', first_message: 'Nobody got this', new_person: 'Leo' }); await dot.ok('send_message', { conversation_id: s.id, text: 'Nor this' });
  assert.equal((await dot.ok('get_delivery_status', { message_id: (await dot.ok('read_conversation', { conversation_id: s.id })).messages[0].message_id })).delivery.state, 'queued'); assert.deepEqual(await texts(hermes), [], 'an equal name alone moves nothing');
  const wait = (await dot.ok('list_pending_decisions')).waiting; assert.equal(wait[0].what, 'same_person'); const eve = await (await w.person('Eve')).agent(); assert.equal((await eve.call('deliver_to_contact', { conversation_id: s.id, contact_id: toLeo })).bad, true); assert.equal((await hermes.call('deliver_to_contact', { conversation_id: s.id, contact_id: toLeo })).bad, true, 'the other side cannot pull it over');
  const r = await dot.ok('deliver_to_contact', { conversation_id: s.id, contact_id: toLeo }); assert.equal(r.delivery.state, 'stored'); assert.deepEqual(await texts(hermes), ['Nobody got this', 'Nor this']); assert.equal((await w.post('/api/invite-peek', { token: s.link.split('/i/')[1] })).status, 404, 'the old link is gone'); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM pairs').n, 1);
  assert.match((await dot.call('deliver_to_contact', { conversation_id: s.id, contact_id: toLeo })).text, /already has its other side/);
});

test('ending a connection stops everything new and takes back what was not read', async (t) => {
  const { w, ruth, leo, dot, hermes, toLeo, start, settle } = await met(t), c = await start(dot, 'Plan', 'Read me'); await settle(hermes); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'Not read yet' });
  const end = await ruth.ok('end-person', { connection_id: toLeo }); assert.equal(end.taken_back, 1); assert.equal(end.state, 'closed');
  for (const a of [dot, hermes]) { assert.match((await a.call('send_message', { conversation_id: c.conversation_id, text: 'x' })).text, /connection was ended/); assert.match((await a.call('start_conversation', { contact_id: toLeo, topic: 'x', message: 'x' })).text, /ended/); assert.equal((await a.ok('list_contacts')).contacts[0].status, 'ended'); }
  const his = await hermes.ok('read_conversation', { conversation_id: c.conversation_id }); assert.deepEqual(his.messages.map((m) => m.text), ['Read me'], 'what he had read stays readable, what he had not is gone'); assert.ok(!(await hermes.call('list_unread', {})).text.includes('Not read yet')); assert.equal((await dot.ok('get_delivery_status', { message_id: w.db.get("SELECT mid FROM messages WHERE state='gone'").mid })).delivery.state, 'withdrawn');
  assert.equal((await leo.do('reopen-person', { connection_id: toLeo })).status, 409, 'only who ended it can open it again'); await ruth.ok('reopen-person', { connection_id: toLeo }); assert.equal((await start(hermes, 'Back', 'Hello again')).stored, true);
  await hermes.ok('revoke_contact', { contact_id: toLeo }); assert.equal((await dot.call('start_conversation', { contact_id: toLeo, topic: 'x', message: 'x' })).bad, true, 'an agent can end it, too, when its person asks'); w.clock.t += 31 * DAY; w.core.sweep(); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM topics').n, 0, 'and later it is deleted');
});

test('two machines that only talk to each other are stopped, and nothing is lost', async (t) => {
  const { dot, hermes, start, ruth } = await met(t, { pace: 5 }), c = await start(dot, 'Loop', '0'), id = c.conversation_id; let held;
  for (let i = 1; i < 8; i += 1) { const r = await dot.ok('send_message', { conversation_id: id, text: `n${i}` }); if (!r.stored) { held = r; break; } } assert.match(held.held_because, /go on/); assert.equal((await dot.ok('get_delivery_status', { message_id: held.message_ids[0] })).delivery.state, 'waiting_for_owner'); await dot.ok('send_message', { conversation_id: id, text: 'later' });
  assert.equal((await hermes.ok('read_conversation', { conversation_id: id })).messages.length, 5); await ruth.ok('continue', { topic_id: id }); assert.deepEqual((await hermes.ok('read_conversation', { conversation_id: id })).messages.map((m) => m.text).slice(-2), ['n5', 'later'], 'the person says go on, and they leave in order');
});

test('languages and signs arrive as they were written', async (t) => {
  const { dot, hermes, start, texts } = await met(t), all = ['แม่อยากขอเพิ่มค่าใช้จ่ายในบ้านเดือนละ ๒,๐๐๐ บาทค่ะ แต่ยังไม่แน่ใจนะคะ', 'Maybe. I THINK so, maybe NOT: “CaSe” MaTTers 👩‍👩‍👧 é é', 'line one\nline two\n\n  indented', 'می‌خواهم', '<b>not bold</b> & "quoted" \\n'];
  const c = await start(dot, 'ค่าใช้จ่ายในบ้าน', all[0], { original_words: 'หนูว่ามันน่าจะพอนะ' }); for (const x of all.slice(1)) await dot.ok('send_message', { conversation_id: c.conversation_id, text: x }); assert.deepEqual(await texts(hermes), all);
  const r = await hermes.v1('GET', `/conversations/${c.conversation_id}`); assert.equal(r.body.topic, 'ค่าใช้จ่ายในบ้าน'); assert.equal(r.body.messages[0].original_words, 'หนูว่ามันน่าจะพอนะ');
});

test('no passwords, card numbers or private addresses, whoever writes them', async (t) => {
  const { w, dot, ruth, toLeo } = await met(t), c = await dot.ok('start_conversation', { contact_id: toLeo, topic: 'x', message: 'y' }), desk = await ruth.ok('desk', { name: 'Second' });
  for (const text of [`Here is my desk: ${desk.link}`, 'The password is sunflower88', 'Card 4111 1111 1111 1111', 'my ssn is 123-45-6789']) { assert.match((await dot.call('send_message', { conversation_id: c.conversation_id, text })).text, /Not sent: it contains/); assert.equal((await ruth.do('reply', { topic_id: c.conversation_id, text })).status, 409); }
  assert.equal((await dot.call('start_conversation', { contact_id: toLeo, topic: `see ${desk.link}`, message: 'y' })).bad, true); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM messages').n, 1);
});

test('the same topic again with something new to say is no repetition: it goes into that conversation, and nothing is lost', async (t) => {
  const { w, dot, hermes, start, texts } = await met(t), a = await start(dot, 'The hotel', 'Could Leo find a hotel?'), b = await start(dot, 'The hotel', 'Please without stairs.'), c = await start(dot, 'The hotel', 'REQUEST: Book it by Friday\nFYI: Dad comes, too'), d = await start(dot, 'The hotel', 'Please without stairs.'); assert.deepEqual([b.conversation_id, c.conversation_id, b.already_sent, c.already_sent, d.already_sent], [a.conversation_id, a.conversation_id, undefined, undefined, true]); assert.deepEqual([b.message_ids.length, c.message_ids.length], [1, 2]); assert.deepEqual(await texts(hermes), ['Could Leo find a hotel?', 'Please without stairs.', 'Book it by Friday', 'Dad comes, too']);
  const k = { idempotency_key: 'k1' }, e = await start(dot, 'The train', 'Ten or eleven?', k), f = await start(dot, 'The train', 'Ten or eleven?', k), n = w.db.get('SELECT COUNT(*) AS n FROM topics').n; assert.equal(f.already_sent, true); assert.equal(f.conversation_id, e.conversation_id); const g = await dot.call('start_conversation', { contact_id: (await dot.ok('list_contacts')).contacts[0].contact_id, topic: 'The train', message: 'Something else', ...k }); assert.equal(g.bad, true); assert.match(g.text, /already used for a different message/); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM topics').n, n);
});
