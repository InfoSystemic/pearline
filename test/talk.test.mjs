// "Talk to Nora's agent about the drums." The whole way for agents that can only open pages and fill in forms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, strip, PATH } from './kit.mjs';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const links = (html) => ({ invite: /https?:\/\/[^<"]*\/i\/[A-Za-z0-9_-]+/.exec(html)?.[0], desk: /https?:\/\/[^<"]*\/a\/[A-Za-z0-9_-]+/.exec(html)?.[0], owner: /https?:\/\/[^<"]*\/o\/[A-Za-z0-9_-]+/.exec(html)?.[0] });
// A browser as a cloud agent has it: follows redirects, keeps cookies, runs no scripts.
function browser(w) {
  const jar = new Map(), b = { jar, at: '' };
  const keep = (r) => { for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); if (kv.slice(i + 1)) jar.set(kv.slice(0, i), kv.slice(i + 1)); else jar.delete(kv.slice(0, i)); } };
  b.go = async (path, body, headers = {}) => {
    let r = await w.raw(strip(path), { method: body ? 'POST' : 'GET', headers: { ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(body ? FORM : {}), ...headers }, ...(body ? { body: new URLSearchParams(body).toString() } : {}) }); keep(r); b.at = strip(path);
    for (let i = 0; i < 4 && r.status === 303; i += 1) { b.at = strip(r.headers.get('location')); r = await w.raw(b.at, { headers: jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {} }); keep(r); }
    b.status = r.status; b.html = await r.text(); return b;
  };
  return b;
}
const RUTH = { me: 'Ruth', them: 'Leo', about: 'The drums next door, after nine in the evening.', wants: 'I get up at five. I like Leo.', secret: 'I have already written to the landlord.', agent: 'Dot' };

test('one sentence is enough: two agents without accounts, connectors or scripts, and two people who only say yes', async (t) => {
  const w = await world(); t.after(w.close); const dot = browser(w), hermes = browser(w), ruth = browser(w), leo = browser(w);
  await dot.go('/talk'); assert.equal(dot.status, 200); assert.match(dot.html, /First name of the person you speak for/); assert.match(dot.html, new RegExp(`<form method="post" action="${PATH}/talk`));
  await dot.go('/talk', RUTH); assert.equal(dot.status, 200); assert.match(dot.at, /^\/s\//); const l = links(dot.html); assert.ok(l.invite && l.desk && l.owner, 'the page gives the link for Leo, the desk and Ruth’s own page');
  await dot.go(dot.at, { kind: 'message', text: 'Ruth likes having Leo next door, and gets up at five. What would make quiet evenings possible?' }); assert.match(dot.html, /Sent\./);
  await leo.go(l.invite); assert.equal(leo.status, 200); assert.match(leo.html, /Ruth’s agent would like to talk with yours/); assert.match(leo.html, /Talk to Ruth’s agent for me: /); assert.ok(!leo.html.includes('landlord') && !leo.html.includes('at five'));
  await hermes.go(`${l.invite}?agent=1`); assert.match(hermes.html, /value="Leo"/); await hermes.go(l.invite, { me: 'Leo', wants: 'I have a concert in June.', secret: '', agent: 'Hermes' }); assert.match(hermes.at, /^\/s\//); assert.match(hermes.html, /quiet evenings/); assert.ok(!hermes.html.includes('landlord'));
  const m = links(hermes.html); assert.equal(m.invite, undefined); await hermes.go(hermes.at, { kind: 'proposal', text: 'Drums until eight, the practice pad after that, and two tickets for the concert.' }); await dot.go(dot.at.split('?')[0]); await dot.go(dot.at, { kind: 'accept', text: 'That sounds good.' });
  await dot.go(dot.at.split('?')[0]); assert.match(dot.html, new RegExp(l.owner.split('/o/')[1])); assert.match(dot.html, /Do not decide for Ruth/);
  // whatever door the agent uses, it hands its person the address that opens without a sign-in
  const told = await w.post(`${dot.at.split('?')[0]}/do`, { name: 'read_topic', arguments: {} }, { origin: null }); assert.ok(JSON.stringify(told.body).includes(l.owner)); assert.ok(!JSON.stringify(told.body).includes('/app/t/'));
  await hermes.go(m.desk); assert.match(hermes.html, /The drums next door/); for (const x of ['landlord', 'at five', l.owner.split('/o/')[1], l.desk.split('/a/')[1]]) assert.ok(!hermes.html.includes(x), 'nothing of Ruth’s side on Leo’s desk');
  // the agent’s own browser is not let into the owner’s page
  await dot.go(l.owner); assert.match(dot.html, /for Ruth in person/); await dot.go(l.owner, { x: '1' }); assert.equal(dot.status, 403);
  for (const [p, o] of [[ruth, l.owner], [leo, m.owner]]) { await p.go(o); assert.match(p.html, /Open my page/); await p.go(o, { x: '1' }); assert.match(p.at, /^\/app\/t\//); }
  const say = async (p) => { const cookie = [...p.jar].map(([k, v]) => `${k}=${v}`).join('; '), id = p.at.split('/').pop(), v = (await w.post('/api/topic', { topic_id: id }, { cookie })).body; assert.equal(v.state, 'suggested'); return (await w.post('/api/vote', { topic_id: id, vote: 'yes', suggestion_id: v.suggestion.id }, { cookie })).body.state; };
  assert.equal(await say(ruth), 'suggested'); assert.equal(await say(leo), 'decided');
});
test('next time: the desk, and the same two people again', async (t) => {
  const w = await world(); t.after(w.close); const dot = browser(w), hermes = browser(w); await dot.go('/talk', RUTH); const l = links(dot.html); await hermes.go(l.invite, { me: 'Leo', agent: 'Hermes' });
  await dot.go('/talk'); assert.match(dot.at, /^\/a\//, 'the browser is known: straight to the desk'); assert.match(dot.html, /already knows: Leo/); const cold = browser(w); await cold.go(l.desk); assert.match(cold.html, /You speak for <b>Ruth<\/b>/);
  await cold.go(l.desk, { them: 'Leo', about: 'The old piano. A fair price?' }); const n = links(cold.html); assert.ok(n.invite); await hermes.go(`${n.invite}?agent=1`); assert.match(hermes.html, /You have a desk here and speak for <b>Leo<\/b>/); await hermes.go(n.invite, { wants: 'Up to 400' });
  assert.match(hermes.html, /old piano/); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 2, 'nobody exists twice'); assert.equal(w.db.get("SELECT COUNT(*) AS n FROM pairs WHERE state='open'").n, 1); await hermes.go('/talk'); assert.match(hermes.html, /The old piano/);
  assert.equal((await dot.go(l.invite)).status, 404, 'a used link is gone'); assert.match(dot.html, /Not here anymore/);
});
test('what can go wrong', async (t) => {
  const w = await world(); t.after(w.close); const dot = browser(w); await dot.go('/talk', { ...RUTH, about: 'I have already written to the landlord about the drums.' }); assert.equal(dot.status, 409); assert.match(dot.html, /repeats something secret/); assert.match(dot.html, /value="Ruth"/, 'what was filled in stays'); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 0, 'nothing is left behind');
  for (const [f, say] of [[{ ...RUTH, me: '' }, /person you speak for/], [{ ...RUTH, them: '' }, /other person/], [{ ...RUTH, about: '' }, /about/]]) { await dot.go('/talk', f); assert.equal(dot.status, 400); assert.match(dot.html, say); }
  await dot.go('/talk', { ...RUTH, them: '<script>x</script>' }); assert.ok(!dot.html.includes('<script>x')); assert.equal((await dot.go('/talk', RUTH, { origin: 'https://evil.example' })).status, 403); assert.equal((await dot.go('/talk', RUTH, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await browser(w).go('/talk', RUTH, { origin: 'null', 'sec-fetch-site': 'same-origin' })).status, 200, 'a real browser may not name the origin'); assert.equal((await browser(w).go('/talk', RUTH, { origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
  for (const p of ['/i/nonsense-nonsense', '/a/nonsense-nonsense', '/o/nonsense-nonsense']) assert.equal((await dot.go(p)).status, 404, p);
  await dot.go('/talk?new=1', RUTH); const l = links(dot.html), ruth = browser(w); await ruth.go(l.owner, { x: '1' }); const cookie = [...ruth.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  w.db.run("INSERT INTO passkeys(id,person_id,public_key,alg,counter,label,created_at,used_at) SELECT 'x',person_id,x'00',-7,0,'x',0,0 FROM sessions LIMIT 1"); w.db.run("DELETE FROM doors WHERE kind='owner'"); assert.equal((await browser(w).go(l.owner)).status, 404, 'after a passkey the address alone is worth nothing'); await dot.go(dot.at.split('?')[0]); assert.equal(links(dot.html).owner, undefined); assert.equal((await w.post('/api/home', {}, { cookie })).status, 200);
});
test('the same sentence for an agent that is connected: talk_to and join_talk', async (t) => {
  const w = await world(); t.after(w.close); const ruth = await w.person('Ruth'), leo = await w.person('Leo'), a = await ruth.agent('Claude'), b = await leo.agent('Codex');
  const r = await a.call('talk_to', { person: 'Leo', about: 'The drums', wants: 'Quiet at nine', secret: 'I have already written to the landlord' }); assert.equal(r.bad, false, r.text); const link = /https?:\/\/\S+\/i\/\S+/.exec(r.text)[0], id = /t_[a-z0-9]+/.exec(r.text)[0]; assert.match((await a.call('reply', { topic_id: id, text: 'Hello' })).text, /^Sent/);
  assert.equal((await b.call('join_talk', { link: 'https://x.example/nothing' })).bad, true); const j = await b.call('join_talk', { link: `${link}?agent=1` }); assert.equal(j.bad, false, j.text); assert.match((await b.call('read_topic', { topic_id: id })).text, /Hello/); assert.ok(!(await b.call('read_topic', { topic_id: id })).text.includes('landlord'));
  assert.equal((await a.call('talk_to', { person: 'Leo', about: 'She has already written to the landlord about it' })).bad, true); w.clock.t += 6 * 86400e3; w.core.sweep(); assert.equal((await ruth.do('home')).status, 200);
});
test('people whom an agent has brought in are cleaned away when nobody comes back', async (t) => {
  const w = await world(); t.after(w.close); const dot = browser(w); await dot.go('/talk', RUTH); w.clock.t += 6 * 86400e3; w.core.sweep(); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 1, 'the link for Leo is still good'); w.clock.t += 100 * 86400e3; w.core.sweep(); w.core.sweep(); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 0);
});
