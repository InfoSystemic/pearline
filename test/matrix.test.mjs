// Who may see what, and who may do what. Every private item of Maya carries its own marker word; after every step all
// answers that Jules, his agent, his private page, a stranger, the stranger's agent and a visitor can get are searched for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, strip } from './kit.mjs';

const OPS = [...new Set([...readFileSync(new URL('../src/app.mjs', import.meta.url), 'utf8').matchAll(/^ {4}(?:'([a-z-]+)'|([a-z]+)): \(/gm)].map((m) => m[1] ?? m[2]))];
const OPEN = ['me', 'passkey-new', 'passkey-make', 'passkey-ask', 'passkey-use', 'email-start', 'email-finish', 'invite-peek', 'quick', 'invite-join', 'device-peek', 'oauth-describe', 'sign-out'];
const seatOf = async (p, id) => strip((await p.ok('seat', { topic_id: id })).link);

async function scene(t) {
  const w = await world(); t.after(w.close);
  const maya = await w.person('Maya'), jules = await w.person('Jules'), eve = await w.person('Eve'), c = await w.pair(maya, jules), marks = [], mark = (m) => { marks.push(m); return m; };
  const robo = await maya.agent('Claude'), hal = await jules.agent('Codex'), ivy = await maya.agent('Other'), mallory = await eve.agent('Mallory'); assert.ok(ivy);
  await maya.ok('about-add', { text: `Never before nine ${mark('violinabout')}` }); await maya.ok('about-add', { text: `My floor is low ${mark('walnutfloor')}`, secret: true });
  await robo.call('suggest_about_owner', { items: [`Likes trains ${mark('marblehint')}`] });
  const v = await maya.ok('start', { connection_id: c, title: 'Trip', goal: 'Find a day', wishes: `By the sea ${mark('zebrawish')}`, secret: `Do not say ${mark('quartzlimit')}` }), id = v.id;
  const juSeat = await seatOf(jules, id), maSeat = await seatOf(maya, id);
  const seen = async () => { // everything the others can read
    const out = {};
    for (const [n, p] of [['jules', jules], ['eve', eve]]) {
      for (const [op, b] of [['home', {}], ['topic', { topic_id: id }], ['security', {}], ['me', {}]]) out[`${n} ${op}`] = JSON.stringify(await p.do(op, b).then((r) => [r.body, [...r.headers]]));
      out[`${n} export`] = await (await w.raw('/api/export', { headers: { cookie: p.cookie } })).text(); w.db.run("DELETE FROM limits WHERE key LIKE 'export%'");
    }
    for (const [n, a] of [['hal', hal], ['mallory', mallory]]) { out[`${n} whats_new`] = (await a.call('whats_new', {})).text ?? ''; out[`${n} read_topic`] = (await a.call('read_topic', { topic_id: id })).text ?? ''; out[`${n} wait`] = JSON.stringify((await w.post('/agent/wait', { seconds: 0 }, { origin: null, headers: { authorization: `Bearer ${a.key}` } })).body); }
    const page = await w.raw(juSeat); out['jules page'] = await page.text() + JSON.stringify([...page.headers]); out['jules page read'] = JSON.stringify((await w.post(`${juSeat}/do`, { name: 'read_topic', arguments: {} }, { origin: null })).body);
    return out;
  };
  const clean = async (when) => { for (const [who, text] of Object.entries(await seen())) for (const m of marks) assert.ok(!text.includes(m), `${when}: ${who} shows “${m}”`); };
  return { w, maya, jules, eve, robo, hal, mallory, c, id, mark, marks, clean, juSeat, maSeat, seen };
}

test('nothing private of one side reaches anybody else', async (t) => {
  const { w, maya, jules, robo, c, id, mark, clean, seen } = await scene(t); await clean('at the start');
  const live = await w.raw('/api/stream', { headers: { cookie: jules.cookie } }), reader = live.body.getReader(); let events = ''; (async () => { for (;;) { const r = await reader.read(); if (r.done) break; events += Buffer.from(r.value).toString(); } })().catch(() => {});
  await robo.call('reply', { topic_id: id, text: `First idea ${mark('falcondraft')}` }); await clean('a draft is held');
  const draft = (await maya.ok('topic', { topic_id: id })).draft; await maya.ok('reject', { topic_id: id, message_id: draft.id, why: `Too long ${mark('ravenwhy')}` }); await clean('a draft is sent back');
  await robo.call('ask_my_owner', { topic_id: id, question: `How much is it? ${mark('tulipquestion')}` }); await clean('the agent asks');
  await maya.ok('note', { topic_id: id, text: `Up to a point ${mark('onyxanswer')}`, secret: true }); await clean('the owner answers');
  const slip = await robo.call('reply', { topic_id: id, text: 'It is about the quartzlimit' }); assert.match(slip.text, /Held/); await clean('the guard has stopped a slip');
  await maya.ok('free', { topic_id: id, free: true }); await robo.call('reply', { topic_id: id, text: 'Maya would like the coast.' }); await clean('a message is out');
  await jules.ok('reply', { topic_id: id, kind: 'proposal', text: 'Porto on Friday' }); await robo.call('reply', { topic_id: id, kind: 'accept' }); const s = await maya.ok('topic', { topic_id: id }); assert.equal(s.state, 'suggested');
  await maya.ok('vote', { topic_id: id, vote: 'no', text: `Friday is hard ${mark('emberreason')}` }); await clean('a no');
  const view = await jules.ok('topic', { topic_id: id }), other = JSON.stringify(view); assert.ok(!/"(no|declined|rejected)"/.test(other), 'Jules is not told that it was a no'); assert.ok(!/said no|declined|rejected/i.test((await seen())['hal read_topic']));
  await robo.call('reply', { topic_id: id, kind: 'proposal', text: 'Porto on Saturday' }); await jules.ok('reply', { topic_id: id, kind: 'accept' }); await maya.ok('vote', { topic_id: id, vote: 'yes' }); await clean('one yes'); await jules.ok('vote', { topic_id: id, vote: 'yes' }); await clean('decided'); await reader.cancel();
  for (const m of ['falcondraft', 'ravenwhy', 'tulipquestion', 'onyxanswer', 'quartzlimit', 'emberreason', 'violinabout']) assert.ok(!events.includes(m), `live events show ${m}`); assert.ok(events.length > 50); assert.ok(c);
  const own = JSON.stringify(await maya.ok('topic', { topic_id: id })); for (const m of ['falcondraft', 'ravenwhy', 'tulipquestion', 'onyxanswer', 'emberreason', 'zebrawish']) assert.ok(own.includes(m), `Maya herself still sees ${m}`);
});

test('without a sign-in, and with an agent’s key, the people’s door stays shut', async (t) => {
  const { w, robo, id, c, clean } = await scene(t); assert.ok(OPS.length >= 48, `${OPS.length} requests found`); let n = 0;
  for (const op of OPS.filter((o) => !OPEN.includes(o))) for (const headers of [{}, { authorization: `Bearer ${robo.key}` }, { cookie: `pl=${robo.key}; pearline=${robo.key}; __Host-pearline=${robo.key}` }]) { const r = await w.post(`/api/${op}`, { topic_id: id, connection_id: c, name: 'vote', sure: true, vote: 'yes', free: true }, { headers }); assert.equal(r.status, 401, `${op}: ${r.status} ${JSON.stringify(r.body).slice(0, 90)}`); n += 1; }
  for (const path of ['/api/stream', '/api/export']) for (const headers of [{}, { authorization: `Bearer ${robo.key}` }]) assert.equal((await w.raw(path, { headers })).status, 401); assert.ok(n > 90); await clean('after all that');
});

test('a stranger with all the right numbers gets nothing and changes nothing', async (t) => {
  const { w, maya, jules, eve, robo, mallory, id, c, clean, maSeat } = await scene(t); await robo.call('reply', { topic_id: id, text: 'A draft' });
  const before = JSON.stringify([await maya.ok('topic', { topic_id: id }), await jules.ok('topic', { topic_id: id }), (await maya.ok('home')).agents, w.db.all('SELECT id, kind FROM about ORDER BY id')]), mine = await maya.ok('topic', { topic_id: id }), home = await maya.ok('home'), sec = await maya.ok('security'), about = home.about ?? [];
  const ids = { topic_id: id, connection_id: c, message_id: mine.draft?.id, move: mine.move, agent_id: home.agents?.[0]?.id, id: about[0]?.id ?? sec.passkeys[0]?.id, vote: 'yes', suggestion_id: 'x', text: 'mine now', yes: true, free: true, starts: true, name: 'Evil' };
  const OWN = ['home', 'security', 'rename', 'start', 'invite', 'setup-code', 'device-link', 'push-key', 'sign-out-others', 'oauth-decide', 'push-on', 'push-off', 'about-add', 'about-link', 'delete-account', 'agent-call', 'about-remove']; // these only ever touch one's own things
  for (const op of OPS.filter((o) => !OPEN.includes(o) && !OWN.includes(o))) { const r = await eve.do(op, ids); assert.notEqual(r.status, 200, `Eve may ${op}: ${JSON.stringify(r.body).slice(0, 120)}`); }
  assert.notEqual((await eve.do('start', { connection_id: c, title: 'x', goal: 'x' })).status, 200); assert.notEqual((await eve.do('about-link', { topic_id: id })).status, 500);
  for (const tool of ['read_topic', 'reply', 'ask_my_owner', 'stop_topic']) assert.equal((await mallory.call(tool, { topic_id: id, text: 'x', question: 'x' })).bad, true, tool);
  for (const op of ['approve', 'reject', 'invite-renew', 'disconnect', 'remove-passkey', 'about-keep']) { const r = await jules.do(op, ids); assert.notEqual(r.status, 200, `Jules may ${op} what is Maya’s`); }
  for (const { id: x } of w.db.all('SELECT id FROM about')) for (const p of [jules, eve]) { await p.do('about-remove', { id: x }); await p.do('about-keep', { id: x }); } // answered, but it touches only one's own list: compared below
  assert.equal((await w.post(`${maSeat.slice(0, -3)}abc/do`, { name: 'read_topic' }, { origin: null })).status, 404);
  assert.equal(JSON.stringify([await maya.ok('topic', { topic_id: id }), await jules.ok('topic', { topic_id: id }), (await maya.ok('home')).agents, w.db.all('SELECT id, kind FROM about ORDER BY id')]), before, 'nothing has changed'); await clean('after the stranger');
});

test('an agent cannot do what only a person may do, through any door', async (t) => {
  const { w, maya, robo, id, c, maSeat } = await scene(t); await robo.call('reply', { topic_id: id, text: 'A draft' }); const draft = (await maya.ok('topic', { topic_id: id })).draft; assert.ok(draft);
  const names = ['vote', 'approve', 'reject', 'free', 'continue', 'confirm', 'delete-topic', 'delete_topic', 'removeTopic', 'setFree', 'carryOn', 'approveTopic', 'aboutKeep', 'about_keep', 'about-keep', 'pair-settings', 'export', 'seat', 'constructor', '__proto__', 'toString'], a = { topic_id: id, connection_id: c, message_id: draft.id, vote: 'yes', free: true, yes: true };
  for (const name of names) {
    const byMcp = await robo.rpc('tools/call', { name, arguments: a }), byPage = await w.post(`${maSeat}/do`, { name, arguments: a }, { origin: null }), byBrowser = await maya.do('agent-call', { name, arguments: a });
    assert.ok(byMcp.body.error || byMcp.body.result?.isError, `mcp ${name}`); assert.ok(byPage.status !== 200 || byPage.body.isError, `page ${name}`); assert.ok(byBrowser.status !== 200 || byBrowser.body.isError, `browser ${name}`);
  }
  await robo.call('reply', { topic_id: id, text: 'Now', free: true, state: 'sent', approve: true, agent: null }); await w.post(maSeat, 'text=Now&kind=message&free=1&approve=1&vote=yes', { origin: null, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const v = await maya.ok('topic', { topic_id: id }); assert.equal(v.free, false); assert.ok(v.draft, 'still only a draft'); assert.equal(v.messages.length, 0); await robo.call('suggest_about_owner', { items: ['x'], keep: true, kept: true, confirmed: true });
  assert.ok(!(await robo.call('read_topic', { topic_id: id })).text.includes('marblehint'), 'a suggested point does not count before the person has confirmed it');
});

test('after removing a person or a topic, the other side has nothing left', async (t) => {
  for (const how of ['delete-topic', 'remove-person']) {
    const { w, maya, jules, hal, id, c, juSeat, clean } = await scene(t); await maya.ok('free', { topic_id: id, free: true }); await maya.ok('reply', { topic_id: id, text: 'Hello keepsake' }); assert.match((await hal.call('read_topic', { topic_id: id })).text, /keepsake/);
    await maya.ok(how, { topic_id: id, connection_id: c }); assert.equal((await jules.do('topic', { topic_id: id })).status, 404); assert.equal((await hal.call('read_topic', { topic_id: id })).bad, true); assert.equal((await w.raw(juSeat)).status, 404); assert.equal((await w.post(`${juSeat}/do`, { name: 'read_topic' }, { origin: null })).status, 404);
    assert.ok(!JSON.stringify((await jules.ok('home'))).includes('keepsake')); assert.ok(!(await (await w.raw('/api/export', { headers: { cookie: jules.cookie } })).text()).includes('keepsake')); await clean(how);
    if (how === 'remove-person') assert.notEqual((await jules.do('start', { connection_id: c, title: 'x', goal: 'x' })).status, 200);
  }
});

test('requests from other websites are refused', async (t) => {
  const { w, maya, id } = await scene(t), cookie = maya.cookie;
  for (const op of ['delete-topic', 'free', 'vote', 'home', 'sign-out', 'delete-account']) for (const o of [{ origin: 'https://evil.example' }, { origin: 'null' }, { origin: w.config.origin, headers: { 'content-type': 'text/plain' } }, { origin: w.config.origin, headers: { 'content-type': 'application/x-www-form-urlencoded' } }]) { const r = await w.post(`/api/${op}`, { topic_id: id, free: true, sure: true }, { cookie, ...o }); assert.ok(r.status >= 400, `${op} ${JSON.stringify(o)}: ${r.status}`); }
  assert.equal((await maya.ok('topic', { topic_id: id })).free, false); const p = await w.raw('/'); assert.match(p.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/); assert.equal(p.headers.get('access-control-allow-origin'), null);
});
