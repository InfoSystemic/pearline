// Who may see what, and who may do what. Every private item of Maya carries its own marker word; after every step all
// answers that Jules, his agent, his private page, a stranger, the stranger's agent and a visitor can get are searched for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, strip } from './kit.mjs';

const OPS = [...new Set([...readFileSync(new URL('../src/app.mjs', import.meta.url), 'utf8').matchAll(/^ {4}(?:'([a-z-]+)'|([a-z]+)): \(/gm)].map((m) => m[1] ?? m[2]))];
const OPEN = ['me', 'passkey-new', 'passkey-make', 'passkey-ask', 'passkey-use', 'email-start', 'email-finish', 'password-use', 'page-use', 'invite-peek', 'quick', 'invite-join', 'device-peek', 'oauth-describe', 'sign-out'];
const seatOf = async (p, id) => strip((await p.ok('seat', { topic_id: id })).link);

async function scene(t) {
  const w = await world({ hooksPrivate: true }); t.after(w.close);
  const maya = await w.person('Maya'), jules = await w.person('Jules'), eve = await w.person('Eve'), c = await w.pair(maya, jules), marks = [], mark = (m) => { marks.push(m); return m; };
  const robo = await maya.agent('Claude'), hal = await jules.agent('Codex'), ivy = await maya.agent('Other'), mallory = await eve.agent('Mallory'); assert.ok(ivy);
  const hook = await w.platform(); await hal.rpc('events/subscribe', { name: 'message.created', arguments: {}, delivery: { mode: 'webhook', url: hook.url, secret: hook.secret } }); await hal.rpc('events/subscribe', { name: 'status.changed', arguments: {}, delivery: { mode: 'webhook', url: hook.url, secret: hook.secret } });
  await maya.ok('about-add', { text: `Never before nine ${mark('violinabout')}` }); await maya.ok('about-add', { text: `My floor is low ${mark('walnutfloor')}`, secret: true });
  w.core.aboutAdd({ me: maya.id, agent: { id: 'x', name: 'Claude' } }, { text: `Likes trains ${mark('marblehint')}` });
  const v = await maya.ok('start', { connection_id: c, title: 'Trip', goal: 'Find a day', wishes: `By the sea ${mark('zebrawish')}`, secret: `Do not say ${mark('quartzlimit')}` }), id = v.id;
  const juSeat = await seatOf(jules, id), maSeat = await seatOf(maya, id), juDesk = strip((await jules.ok('desk', { name: 'Dot' })).link), maDesk = strip((await maya.ok('desk', { name: 'Dot' })).link);
  const seen = async () => { // everything the others can read
    const out = { webhooks: hook.got.map((g) => g.raw).join('\n') };
    for (const [n, p] of [['jules', jules], ['eve', eve]]) {
      for (const [op, b] of [['home', {}], ['topic', { topic_id: id }], ['security', {}], ['me', {}]]) out[`${n} ${op}`] = JSON.stringify(await p.do(op, b).then((r) => [r.body, [...r.headers]]));
      out[`${n} export`] = await (await w.raw('/api/export', { headers: { cookie: p.cookie } })).text(); w.db.run("DELETE FROM limits WHERE key LIKE 'export%'");
    }
    for (const [n, a] of [['hal', hal], ['mallory', mallory]]) for (const [tool, b] of [['list_unread', {}], ['read_conversation', { conversation_id: id }], ['list_conversations', { include_finished: true }], ['list_contacts', {}], ['list_pending_decisions', {}]]) { const r = await a.call(tool, b); out[`${n} ${tool}`] = (r.text ?? '') + JSON.stringify(r.data ?? ''); } for (const [n, a] of [['hal', hal], ['mallory', mallory]]) for (const p of ['/events?cursor=0', '/inbox', '/conversations?include_finished=true']) out[`${n} ${p}`] = JSON.stringify((await a.v1('GET', p)).body);
    for (const [n, p] of [['jules page', juSeat], ['jules desk', juDesk], ['jules desk conversation', `${juDesk}/${id}`], ['jules desk json', `${juDesk}?format=json`]]) { const page = await w.raw(p); out[n] = await page.text() + JSON.stringify([...page.headers]); } out['jules page read'] = JSON.stringify((await w.post(`${juSeat}/do`, { name: 'read_conversation', arguments: {} }, { origin: null })).body);
    return out;
  };
  const clean = async (when) => { for (const [who, text] of Object.entries(await seen())) for (const m of marks) assert.ok(!text.includes(m), `${when}: ${who} shows “${m}”`); };
  return { w, maya, jules, eve, robo, hal, mallory, c, id, mark, marks, clean, juSeat, maSeat, juDesk, maDesk, seen, hook };
}
const say = (a, id, text) => a.ok('send_message', { conversation_id: id, text });

test('nothing private of one side reaches anybody else', async (t) => {
  const { w, maya, jules, robo, id, mark, clean, seen } = await scene(t); await clean('at the start');
  const live = await w.raw('/api/stream', { headers: { cookie: jules.cookie } }), reader = live.body.getReader(); let events = ''; (async () => { for (;;) { const r = await reader.read(); if (r.done) break; events += Buffer.from(r.value).toString(); } })().catch(() => {});
  await say(robo, id, `First idea ${mark('falcondraft')}`); await clean('a draft is held');
  const draft = (await maya.ok('topic', { topic_id: id })).draft; await maya.ok('reject', { topic_id: id, message_id: draft.id, why: `Too long ${mark('ravenwhy')}` }); await clean('a draft is sent back');
  await robo.ok('request_human_decision', { conversation_id: id, question: `How much is it? ${mark('tulipquestion')}` }); await clean('the agent asks');
  await maya.ok('note', { topic_id: id, text: `Up to a point ${mark('onyxanswer')}`, secret: true }); await clean('the owner answers');
  const slip = await say(robo, id, 'It is about the quartzlimit'); assert.equal(slip.stored, false); await clean('the guard has stopped a slip');
  await maya.ok('free', { topic_id: id, free: true }); await say(robo, id, 'Maya would like the coast.'); await clean('a message is out');
  await jules.ok('reply', { topic_id: id, kind: 'proposal', text: 'Porto on Friday' }); const offer = async (a) => (await a.ok('read_conversation', { conversation_id: id })).proposal_on_the_table.message_id; await robo.ok('accept_proposal', { conversation_id: id, proposal_id: await offer(robo) }); const s = await maya.ok('topic', { topic_id: id }); assert.equal(s.state, 'suggested');
  await maya.ok('vote', { topic_id: id, vote: 'no', text: `Friday is hard ${mark('emberreason')}` }); await clean('a no');
  const view = await jules.ok('topic', { topic_id: id }), other = JSON.stringify(view); assert.ok(!/"(no|declined|rejected)"/.test(other), 'Jules is not told that it was a no'); const all = await seen(); assert.ok(!/said no|declined|rejected/i.test(all['hal read_conversation'] + all['hal list_unread']));
  await robo.ok('create_proposal', { conversation_id: id, proposal: 'Porto on Saturday' }); await jules.ok('reply', { topic_id: id, kind: 'accept' }); await maya.ok('vote', { topic_id: id, vote: 'yes' }); await clean('one yes'); await jules.ok('vote', { topic_id: id, vote: 'yes' }); await clean('decided'); await reader.cancel();
  for (const m of ['falcondraft', 'ravenwhy', 'tulipquestion', 'onyxanswer', 'quartzlimit', 'emberreason', 'violinabout']) assert.ok(!events.includes(m), `live events show ${m}`); assert.ok(events.length > 50);
  const own = JSON.stringify(await maya.ok('topic', { topic_id: id })); for (const m of ['falcondraft', 'ravenwhy', 'tulipquestion', 'onyxanswer', 'emberreason', 'zebrawish']) assert.ok(own.includes(m), `Maya herself still sees ${m}`);
});

test('without a sign-in, and with an agent’s key, the people’s door stays shut', async (t) => {
  const { w, robo, id, c, clean } = await scene(t); assert.ok(OPS.length >= 54, `${OPS.length} requests found`); let n = 0;
  for (const op of OPS.filter((o) => !OPEN.includes(o))) for (const headers of [{}, { authorization: `Bearer ${robo.key}` }, { cookie: `pl=${robo.key}; pearline=${robo.key}; __Host-pearline=${robo.key}` }]) { const r = await w.post(`/api/${op}`, { topic_id: id, connection_id: c, name: 'vote', sure: true, vote: 'yes', free: true }, { headers }); assert.equal(r.status, 401, `${op}: ${r.status} ${JSON.stringify(r.body).slice(0, 90)}`); n += 1; }
  for (const path of ['/api/stream', '/api/export']) for (const headers of [{}, { authorization: `Bearer ${robo.key}` }]) assert.equal((await w.raw(path, { headers })).status, 401); assert.ok(n > 90); await clean('after all that');
});

test('a stranger with all the right numbers gets nothing and changes nothing', async (t) => {
  const { w, maya, jules, eve, robo, mallory, id, c, clean, maSeat, maDesk } = await scene(t); await say(robo, id, 'A draft');
  const state = async () => JSON.stringify([w.core.topicView(id, maya.id), w.core.topicView(id, jules.id), (await maya.ok('home')).agents, w.db.all('SELECT id, kind FROM about ORDER BY id'), w.db.all('SELECT id, state FROM pairs')]), before = await state(), mine = await maya.ok('topic', { topic_id: id }), home = await maya.ok('home'), sec = await maya.ok('security');
  const ids = { topic_id: id, connection_id: c, message_id: mine.draft?.id, move: mine.move, agent_id: home.agents?.[0]?.id, id: home.about.saved[0]?.id ?? sec.passkeys[0]?.id, vote: 'yes', suggestion_id: 'x', text: 'mine now', yes: true, free: true, starts: true, name: 'Evil', state: 'done', contact: c };
  const OWN = ['home', 'security', 'rename', 'start', 'invite', 'setup-code', 'device-link', 'push-key', 'sign-out-others', 'oauth-decide', 'push-on', 'push-off', 'about-add', 'about-link', 'delete-account', 'agent-call', 'agent-tools', 'history', 'search', 'test-start', 'test-state', 'about-remove', 'remind', 'availability', 'my-code', 'today', 'plans', 'calendar', 'calendar-on', 'calendar-off', 'look', 'look-renew', 'try-start', 'try-state', 'try-end']; // these only ever touch one's own things
  for (const op of OPS.filter((o) => !OPEN.includes(o) && !OWN.includes(o))) { const r = await eve.do(op, ids); assert.notEqual(r.status, 200, `Eve may ${op}: ${JSON.stringify(r.body).slice(0, 120)}`); }
  assert.deepEqual([(await eve.ok('today')).mine, (await eve.ok('plans')).with], [[], []], 'her own day and plans, and nothing of anybody else'); assert.notEqual((await eve.do('start', { connection_id: c, title: 'x', goal: 'x' })).status, 200); assert.notEqual((await eve.do('about-link', { topic_id: id })).status, 500); assert.equal((await eve.do('desk', { id: home.agents.find((a) => a.how === 'desk').id, renew: true })).status, 404, 'somebody else’s desk');
  for (const tool of w.app.tools.TOOLS) { const a = {}; for (const k of tool.input.required ?? []) a[k] = { contact_id: c, conversation_id: id, message_id: ids.message_id, proposal_id: ids.message_id, status: 'done', muted: true, decision: 'yes', link: 'https://x/i/aaaaaaaaaaaaaaaa' }[k] ?? 'x'; if (['get_profile', 'list_contacts', 'list_conversations', 'list_unread', 'list_pending_decisions', 'prepare_introduction'].includes(tool.name)) continue; if (['set_availability', 'check_connection'].includes(tool.name)) { const r = await mallory.ok(tool.name, {}); assert.ok(!JSON.stringify(r).includes(c), 'only one’s own things'); continue; } if (tool.name === 'acknowledge_messages') a.message_ids = [ids.message_id]; if (['read_sheet', 'get_action_summary'].includes(tool.name)) a.contact_id = c; if (tool.name === 'update_sheet') a.changes = [{ kind: 'good_to_know', text: 'mine now' }]; assert.equal((await mallory.call(tool.name, a)).bad, true, tool.name); }
  for (const op of ['approve', 'reject', 'invite-renew', 'disconnect', 'remove-passkey', 'about-keep', 'desk']) { const r = await jules.do(op, op === 'desk' ? { id: home.agents.find((a) => a.how === 'desk').id } : ids); assert.notEqual(r.status, 200, `Jules may ${op} what is Maya’s`); }
  for (const { id: x } of w.db.all('SELECT id FROM about')) for (const p of [jules, eve]) { await p.do('about-remove', { id: x }); await p.do('about-keep', { id: x }); } // answered, but it touches only one's own list: compared below
  assert.equal((await w.post(`${maSeat.slice(0, -3)}abc/do`, { name: 'read_conversation' }, { origin: null })).status, 404); assert.equal((await w.raw(`${maDesk.slice(0, -3)}abc`)).status, 404);
  const eDesk = strip((await eve.ok('desk', { name: 'x' })).link); assert.equal((await w.raw(`${eDesk}/${id}`)).status, 404, 'a desk opens only its own conversations'); assert.equal((await w.raw(`${eDesk}/${id}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'do=write&text=x' })).status, 404);
  assert.equal(await state(), before, 'nothing has changed'); await clean('after the stranger');
});

test('an agent cannot do what only a person may do, through any door', async (t) => {
  const { w, maya, robo, id, c, maSeat, maDesk } = await scene(t); await say(robo, id, 'A draft'); const draft = (await maya.ok('topic', { topic_id: id })).draft; assert.ok(draft);
  const names = ['vote', 'approve', 'reject', 'free', 'continue', 'confirm', 'sure', 'delete-topic', 'delete_topic', 'removeTopic', 'setFree', 'carryOn', 'approveTopic', 'aboutKeep', 'about_keep', 'about-keep', 'pair-settings', 'export', 'seat', 'desk', 'reopen-person', 'constructor', '__proto__', 'toString'], a = { topic_id: id, connection_id: c, message_id: draft.id, vote: 'yes', free: true, yes: true };
  for (const name of names) {
    const byMcp = await robo.rpc('tools/call', { name, arguments: a }), byPage = await w.post(`${maSeat}/do`, { name, arguments: a }, { origin: null }), byDesk = await w.post(`${maDesk}/${id}/do`, { name, arguments: a }, { origin: null }), byBrowser = await maya.do('agent-call', { name, arguments: a });
    assert.ok(byMcp.body.error || byMcp.body.result?.isError, `mcp ${name}`); assert.ok(byPage.status !== 200 || byPage.body.isError, `page ${name}`); assert.ok(byDesk.status !== 200 || byDesk.body.isError, `desk ${name}`); assert.ok(byBrowser.status !== 200 || byBrowser.body.isError, `browser ${name}`);
  }
  await robo.call('send_message', { conversation_id: id, text: 'Now', free: true }); const FORM = { 'content-type': 'application/x-www-form-urlencoded' }; for (const p of [maSeat, `${maDesk}/${id}`]) await w.post(p, 'do=write&text=Now&kind=message&free=1&approve=1&vote=yes', { origin: null, headers: FORM }); for (const x of ['approve', 'vote', 'free', 'go']) assert.equal((await w.post(maSeat, `do=${x}&text=x`, { origin: null, headers: FORM })).status, 400);
  const v = await maya.ok('topic', { topic_id: id }); assert.equal(v.free, false); assert.ok(v.drafts.length >= 1, 'still only drafts'); assert.equal(v.messages.length, 0);
  assert.ok(!(await robo.call('read_conversation', { conversation_id: id })).text.includes('marblehint'), 'a suggested point does not count before the person has confirmed it');
});

test('after removing a person or a conversation, the other side has nothing left', async (t) => {
  for (const how of ['delete-topic', 'remove-person']) {
    const { w, maya, jules, hal, id, c, juSeat, juDesk, clean, hook } = await scene(t); await maya.ok('free', { topic_id: id, free: true }); await maya.ok('reply', { topic_id: id, text: 'Hello keepsake' }); assert.match((await hal.call('read_conversation', { conversation_id: id })).text, /keepsake/); await hook.until(1);
    await maya.ok(how, { topic_id: id, connection_id: c }); assert.equal((await jules.do('topic', { topic_id: id })).status, 404); assert.equal((await hal.call('read_conversation', { conversation_id: id })).bad, true); assert.equal((await w.raw(juSeat)).status, 404); assert.equal((await w.raw(`${juDesk}/${id}`)).status, 404); assert.equal((await w.post(`${juSeat}/do`, { name: 'read_conversation' }, { origin: null })).status, 404);
    for (const text of [JSON.stringify(await jules.ok('home')), await (await w.raw('/api/export', { headers: { cookie: jules.cookie } })).text(), await (await w.raw(juDesk)).text(), (await hal.call('list_unread', {})).text]) assert.ok(!text.includes('keepsake')); await clean(how);
    if (how === 'remove-person') assert.notEqual((await jules.do('start', { connection_id: c, title: 'x', goal: 'x' })).status, 200);
  }
});

test('requests from other websites are refused', async (t) => {
  const { w, maya, id } = await scene(t), cookie = maya.cookie;
  for (const op of ['delete-topic', 'free', 'vote', 'home', 'sign-out', 'delete-account', 'end-person', 'desk']) for (const o of [{ origin: 'https://evil.example' }, { origin: 'null' }, { origin: w.config.origin, headers: { 'content-type': 'text/plain' } }, { origin: w.config.origin, headers: { 'content-type': 'application/x-www-form-urlencoded' } }]) { const r = await w.post(`/api/${op}`, { topic_id: id, free: true, sure: true }, { cookie, ...o }); assert.ok(r.status >= 400, `${op} ${JSON.stringify(o)}: ${r.status}`); }
  assert.equal((await maya.ok('topic', { topic_id: id })).free, false); const p = await w.raw('/'); assert.match(p.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/); assert.equal(p.headers.get('access-control-allow-origin'), null);
});
