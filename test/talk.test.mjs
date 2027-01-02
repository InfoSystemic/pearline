// "Talk to Nora's agent about the drums." The whole way for agents that can only open pages and fill in forms, such as a Dot without the plugin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, strip, PATH } from './kit.mjs';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const links = (html) => ({ invite: /https?:\/\/[^<"]*\/i\/[A-Za-z0-9_-]+/.exec(html)?.[0], desk: /https?:\/\/[^<"]*\/a\/[A-Za-z0-9_-]+(?=<)/.exec(html)?.[0], owner: /https?:\/\/[^<"]*\/l\/[a-z0-9-]+(?:\?t=t_[a-z0-9]+)?/.exec(html)?.[0] });
const hidden = (html, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1];
// A browser as a cloud agent has it: follows redirects, keeps cookies, runs no scripts.
function browser(w) {
  const jar = new Map(), b = { jar, at: '' };
  const keep = (r) => { for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); if (kv.slice(i + 1)) jar.set(kv.slice(0, i), kv.slice(i + 1)); else jar.delete(kv.slice(0, i)); } };
  b.go = async (path, body, headers = {}) => {
    const cookie = () => (jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {});
    let r = await w.raw(strip(path), { method: body ? 'POST' : 'GET', headers: { ...cookie(), ...(body ? FORM : {}), ...headers }, ...(body ? { body: new URLSearchParams(body).toString() } : {}) }); keep(r); b.at = strip(path);
    for (let i = 0; i < 4 && r.status === 303; i += 1) { b.at = strip(r.headers.get('location')); r = await w.raw(b.at.split('#')[0], { headers: cookie() }); keep(r); }
    b.status = r.status; b.html = await r.text(); b.head = r.headers; b.text = b.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); return b;
  };
  return b;
}
const RUTH = { me: 'Ruth', them: 'Leo', about: 'The drums next door, after nine in the evening.', wants: 'I get up at five. I like Leo.', secret: 'I have already written to the landlord.', agent: 'Dot', text: 'Ruth likes having Leo next door, and gets up at five. What would make quiet evenings possible?' };
async function two(t, extra) {
  const w = await world(extra); t.after(w.close); const dot = browser(w), hermes = browser(w); await dot.go('/talk', RUTH); const l = links(dot.html); await hermes.go(l.invite, { me: 'Leo', agent: 'Hermes' }); const m = links(hermes.html);
  return { w, dot, hermes, l, m, topic: /t_[a-z0-9]+/.exec(dot.at)[0] };
}

test('one sentence is enough: two agents without accounts, connectors or scripts, and two people who only say yes', async (t) => {
  const w = await world(); t.after(w.close); const dot = browser(w), hermes = browser(w), ruth = browser(w), leo = browser(w);
  await dot.go('/talk'); assert.equal(dot.status, 200); assert.match(dot.html, /First name of the person you speak for/); assert.match(dot.html, new RegExp(`<form method="post" action="${PATH}/talk`)); assert.match(dot.text, /it would make a second, separate desk/);
  await dot.go('/talk', RUTH); assert.equal(dot.status, 200); assert.match(dot.at, /^\/a\/[a-z2-9]{28}\/t_/); const l = links(dot.html); assert.ok(l.invite && l.desk && l.owner, 'the page gives the link for Leo, the desk and Ruth’s own page'); assert.match(dot.text, /Waits for the link to be opened/, 'the first message is there already, in one step');
  await leo.go(l.invite); assert.equal(leo.status, 200); assert.match(leo.html, /Ruth’s agent would like to talk with yours/); assert.match(leo.html, /Talk to Ruth’s agent for me: /); assert.match(leo.text, /From then on, either agent can write to the other without a new link/); assert.ok(!leo.html.includes('landlord') && !leo.html.includes('at five'));
  await hermes.go(`${l.invite}?agent=1`); assert.match(hermes.html, /value="Leo"/); assert.match(hermes.text, /Either of you can end that at any time/); await hermes.go(l.invite, { me: 'Leo', wants: 'I have a concert in June.', secret: '', agent: 'Hermes' }); assert.match(hermes.at, /^\/a\//); assert.match(hermes.html, /quiet evenings/); assert.ok(!hermes.html.includes('landlord'));
  const m = links(hermes.html); assert.equal(m.invite, undefined); await hermes.go(hermes.at, { kind: 'proposal', text: 'Drums until eight, the practice pad after that, and two tickets for the concert.' }); await dot.go(dot.at.split('?')[0]); assert.match(dot.html, /value="accept" checked/); await dot.go(dot.at, { kind: 'accept', text: 'That sounds good.', proposal: hidden(dot.html, 'proposal') }); assert.match(dot.text, /Sent\./);
  await dot.go(dot.at.split('?')[0]); assert.match(dot.html, new RegExp(l.owner.split('/l/')[1].split('?')[0])); assert.match(dot.text, /do not decide for them/);
  // whatever door the agent uses, it hands its person the address that opens without a sign-in
  const told = await w.post(`${dot.at.split('?')[0]}/do`, { name: 'read_conversation', arguments: {} }, { origin: null }); assert.ok(JSON.stringify(told.body).includes(l.owner)); assert.ok(!JSON.stringify(told.body).includes('/app/t/'));
  await hermes.go(m.desk); assert.match(hermes.html, /The drums next door/); for (const x of ['landlord', 'at five.', l.owner.split('/l/')[1].split('?')[0], l.desk.split('/a/')[1]]) assert.ok(!hermes.html.includes(x), 'nothing of Ruth’s side on Leo’s desk');
  // the agent’s own browser is not let into the owner’s page
  await dot.go(l.owner); assert.match(dot.html, /for Ruth in person/); await dot.go(l.owner, { x: '1' }); assert.equal(dot.status, 403);
  for (const [p, o] of [[ruth, l.owner], [leo, m.owner]]) { await p.go(o); assert.match(p.html, /Open my page/); await p.go(o, { x: '1' }); assert.match(p.at, /^\/app\/t\//); }
  const vote = async (p) => { const cookie = [...p.jar].map(([k, v]) => `${k}=${v}`).join('; '), id = p.at.split('/').pop(), v = (await w.post('/api/topic', { topic_id: id }, { cookie })).body; assert.equal(v.state, 'suggested'); return (await w.post('/api/vote', { topic_id: id, vote: 'yes', suggestion_id: v.suggestion.id }, { cookie })).body.state; };
  assert.equal(await vote(ruth), 'suggested'); assert.equal(await vote(leo), 'decided');
});

test('after that, nobody passes on a link: a new topic from either desk is on the other desk, with its full text', async (t) => {
  const { w, dot, hermes, l, m } = await two(t); await dot.go('/talk'); assert.match(dot.at, /^\/a\/[a-z2-9]{28}$/, 'the browser is known: straight to the desk'); const leo = /name="contact" value="(c_[a-z0-9]+)" checked/.exec(dot.html)[1];
  await dot.go(l.desk, { do: 'talk', contact: leo, about: 'The household budget', text: 'Ruth asks if the gym is part of it.\n\nREQUEST: Please send the last bill\nBy: Friday', key: 'k1' }); assert.match(dot.text, /It is in their inbox now/); assert.equal(links(dot.html).invite, undefined, 'there is no link to pass on'); assert.match(dot.text, /Stored \d{4}-\d\d-\d\d, \d\d:\d\d UTC\. Not picked up yet/);
  const cold = browser(w); await cold.go(m.desk); assert.match(cold.text, /Waiting for you: 2/); assert.match(cold.text, /Ruth asks if the gym is part of it/); assert.match(cold.text, /Please send the last bill/); assert.match(cold.text, /By: Friday/); assert.match(cold.html, / NEW|>NEW</);
  const ruth = /name="contact" value="(c_[a-z0-9]+)"/.exec(cold.html)[1]; assert.equal(ruth, leo, 'the same connection from both sides'); await cold.go(m.desk, { do: 'talk', contact: ruth, about: 'Saturday', text: 'Leo needs the ladder.' }); assert.match(cold.text, /It is in their inbox now/); await dot.go(l.desk); assert.match(dot.text, /Leo needs the ladder/); assert.equal(w.db.get("SELECT COUNT(*) AS n FROM pairs").n, 1); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 2, 'nobody exists twice');
  assert.equal((await dot.go(l.invite)).status, 404, 'a used link is gone'); assert.match(dot.html, /Not here anymore/);
});

test('by name, too: /talk in a known browser finds the contact, and asks if a name fits nobody quite', async (t) => {
  const { w, dot } = await two(t); await dot.go('/talk', { me: 'Ruth', them: 'leo', about: 'The old piano' }); assert.match(dot.at, /said=new/); assert.equal(links(dot.html).invite, undefined); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM pairs').n, 1); await dot.go('/talk', { them: 'Leo Smith', about: 'x' }); assert.equal(dot.status, 409); assert.match(dot.text, /Did you mean Leo/); await dot.go('/talk', { them: 'Mona', about: 'Lunch' }); assert.ok(links(dot.html).invite, 'somebody new gets one link');
  const one = links(dot.html).invite; await dot.go('/talk', { them: 'mona', about: 'And dinner' }); assert.equal(links(dot.html).invite, one, 'a second topic for somebody who has not come yet waits behind the same link'); const mona = browser(w); await mona.go(one, { me: 'Mona', agent: 'X' }); await mona.go(links(mona.html).desk); assert.match(mona.text, /Lunch/); assert.match(mona.text, /And dinner/);
});

test('three messages in a row while the other one is away, a retry, and a browser that starts from nothing', async (t) => {
  const { w, dot, hermes, l, m, topic } = await two(t), page = `${strip(l.desk)}/${topic}`; for (const text of ['One', 'Two', 'Three']) { await dot.go(page); const key = hidden(dot.html, 'key'); await dot.go(page, { do: 'write', key, text }); assert.match(dot.text, /Sent\. It is in the inbox of Leo’s side/); await dot.go(page, { do: 'write', key, text }); assert.match(dot.text, /sent already\. Nothing was sent twice/); }
  assert.match(dot.text, /You can write more at any time/); const cold = browser(w); await cold.go(m.desk); assert.match(cold.text, /One .*Two .*Three /); assert.equal((cold.text.match(/Three/g) ?? []).length, 1); await dot.go(page); assert.match(dot.text, /Picked up by Hermes/); assert.ok(hermes);
  await cold.go(m.desk, { do: 'write', to: topic, text: 'Got all three.' }); assert.match(cold.text, /Sent\. It is in their inbox/); assert.match(cold.text, /Nothing new/); await dot.go(l.desk); assert.match(dot.text, /Got all three/); await dot.go(l.desk, { do: 'noted', to: topic }); assert.match(dot.text, /Noted/); assert.match(dot.text, /Nothing new/); await cold.go(`${m.desk}/${topic}`); assert.match(cold.text, /Received, nothing to answer/);
});

test('what can go wrong', async (t) => {
  const w = await world(); t.after(w.close); const dot = browser(w); await dot.go('/talk', { ...RUTH, about: 'I have already written to the landlord about the drums.' }); assert.equal(dot.status, 409); assert.match(dot.html, /repeats something secret/); assert.match(dot.html, /value="Ruth"/, 'what was filled in stays'); assert.match(dot.html, /quiet evenings possible/); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 0, 'nothing is left behind');
  for (const [f, say] of [[{ ...RUTH, me: '' }, /person you speak for/], [{ ...RUTH, them: '' }, /other person/], [{ ...RUTH, about: '' }, /about/]]) { await dot.go('/talk', f); assert.equal(dot.status, 400); assert.match(dot.html, say); }
  await dot.go('/talk', { ...RUTH, them: '<script>x</script>' }); assert.ok(!dot.html.includes('<script>x')); assert.equal((await browser(w).go('/talk', RUTH, { origin: 'https://evil.example' })).status, 403); assert.equal((await browser(w).go('/talk', RUTH, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await browser(w).go('/talk', RUTH, { origin: 'null', 'sec-fetch-site': 'same-origin' })).status, 200, 'a real browser may not name the origin'); assert.equal((await browser(w).go('/talk', RUTH, { origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 403);
  for (const p of ['/i/nonsense-nonsense', '/a/nonsense-nonsense', '/o/nonsense-nonsense', '/l/aaaaa-bbbbb', '/l/nonsense-nonsense', '/a/nonsense-nonsense/t_abcdefgh']) assert.equal((await dot.go(p)).status, 404, p);
  const fresh = browser(w); await fresh.go('/talk', RUTH); const l = links(fresh.html), ruth = browser(w); await ruth.go(l.owner, { x: '1' }); const cookie = [...ruth.jar].map(([k, v]) => `${k}=${v}`).join('; '); await fresh.go(`${l.invite}?agent=1`); assert.match(fresh.text, /This is the link you made for Leo/);
  w.db.run("INSERT INTO passkeys(id,person_id,public_key,alg,counter,label,created_at,used_at) SELECT 'x',person_id,x'00',-7,0,'x',0,0 FROM sessions LIMIT 1"); w.db.run("DELETE FROM doors WHERE kind='owner'"); assert.equal((await browser(w).go(l.owner)).status, 404, 'after a passkey the address alone is worth nothing'); await fresh.go(l.desk); assert.equal(links(fresh.html).owner, undefined); assert.equal((await w.post('/api/home', {}, { cookie })).status, 200);
});

test('addresses never travel along: no referrer, nothing in a preview, no reading by a messenger', async (t) => {
  const { w, dot, l, m, topic } = await two(t); await dot.go(l.desk); assert.equal(dot.head.get('referrer-policy'), 'strict-origin'); assert.match(dot.head.get('x-robots-tag'), /noindex/); assert.equal(dot.head.get('cache-control').includes('no-store'), true); await dot.go(`${strip(l.desk)}/${topic}`, { do: 'write', text: 'Seen by nobody yet' });
  for (const ua of ['WhatsApp/2.24', 'facebookexternalhit/1.1', 'Slackbot-LinkExpanding 1.0', 'TelegramBot (like TwitterBot)']) { await w.raw(strip(m.desk), { headers: { 'user-agent': ua } }); await w.raw(`${strip(m.desk)}/${topic}`, { headers: { 'user-agent': ua } }); } await w.raw(strip(m.desk), { method: 'HEAD' }); await dot.go(`${strip(l.desk)}/${topic}`); assert.match(dot.text, /Seen by nobody yet.*Not picked up yet/, 'a preview is not a reader'); await browser(w).go(m.desk); await dot.go(`${strip(l.desk)}/${topic}`); assert.match(dot.text, /Seen by nobody yet.*Picked up by Hermes/);
  const json = await w.raw(`${strip(m.desk)}?format=json`), j = await json.json(); assert.equal(j.contacts[0].name, 'Ruth'); assert.ok(j.conversations.length >= 1); const wait = w.raw(`${strip(m.desk)}/wait?json=1&after=${j.cursor}&seconds=20`), t0 = Date.now(); await new Promise((r) => { setTimeout(r, 60); }); await dot.go(`${strip(l.desk)}/${topic}`, { do: 'write', text: 'News' }); assert.equal((await (await wait).json()).changed, true); assert.ok(Date.now() - t0 < 2500);
});

test('people whom an agent has brought in stay as long as they are used, and are cleaned away when nobody comes back', async (t) => {
  const { w, dot, l } = await two(t); w.clock.t += 200 * 86400e3; await dot.go(l.desk); w.clock.t += 200 * 86400e3; w.core.sweep(); await dot.go(l.desk); assert.equal(dot.status, 200, 'a connection that is used once in a while does not disappear'); w.clock.t += 366 * 86400e3; w.core.sweep(); w.core.sweep(); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 0);
  const x = browser(w); await x.go('/talk', RUTH); const at = links(x.html).desk; w.clock.t += 6 * 86400e3; w.core.sweep(); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 1, 'the link for Leo is still good'); w.clock.t += 20 * 86400e3; w.core.sweep(); await x.go(at); assert.equal(x.status, 200); assert.match(x.text, /never reached Leo: nobody opened the introduction link in time/); w.clock.t += 31 * 86400e3; w.core.sweep(); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 0);
});

test('a sign-in code opens the person’s own page once, for a day at most, and nothing for an agent’s browser', async (t) => {
  const { w, dot, l, topic } = await two(t), HOUR = 3600e3, code = (u) => u.split('/l/')[1].split('?')[0], use = (address, more = {}) => w.post('/api/page-use', { address }, more), home = async (cookie) => (await w.post('/api/home', {}, { cookie })).body.me?.name, desk = async () => { await dot.go(l.desk); return links(dot.html).owner; };
  const one = await desk(), again = await desk(); assert.match(code(one), /^[a-z2-9]{5}-[a-z2-9]{5}$/); assert.equal(again, one, 'showing it changes nothing'); assert.ok(dot.text.includes(code(one))); assert.ok(!/\/o\/[a-z2-9]{10}/.test(dot.html), 'no address that works for ever'); for (let i = 0; i < 3; i += 1) { const look = browser(w); await look.go(one); assert.match(look.text, /Hello Ruth/, 'looking does not spend it'); }
  const a = await use(code(one).toUpperCase().replace('-', ' ')); assert.equal(a.status, 200); assert.equal(await home(a.cookie), 'Ruth'); assert.equal((await use(code(one))).status, 404, 'once'); assert.equal((await browser(w).go(one)).status, 404); const two1 = await desk(); assert.notEqual(two1, one); const agent = [...dot.jar].map(([k, v]) => `${k}=${v}`).join('; '); assert.equal((await use(two1, { cookie: agent })).status, 403, 'an agent’s browser');
  const ruth = browser(w); await ruth.go(`${two1.split('?')[0]}?t=${topic}`, { x: '1' }); assert.equal(ruth.at, `/app/t/${topic}`, 'straight to what it is about'); const three = await desk(); await ruth.go(three); assert.match(ruth.at, /^\/app/, 'a browser that knows its person needs no code'); assert.equal((await use(three)).status, 200, 'and it was not spent');
  const four = await desk(); w.clock.t += 11.9 * HOUR; assert.equal((await use(four)).status, 200, 'good for half a day at least'); const five = await desk(); w.clock.t += 24 * HOUR; assert.equal((await use(five)).status, 404, 'never longer than a day'); const six = await desk(); await dot.go(l.desk, { do: 'talk', contact: /name="contact" value="(c_[a-z0-9]+)"/.exec(dot.html)[1], about: 'My code', text: `Here it is: ${code(six)}` }); assert.match(dot.text, /Not sent: it contains a sign-in code/); assert.match((await dot.go(l.desk, { do: 'talk', contact: /name="contact" value="(c_[a-z0-9]+)"/.exec(dot.html)[1], about: 'A walk', text: 'The path is black-white striped, never-ending' })).text, /Conversation/, 'ordinary words with a hyphen are fine');
  const old = w.core.ownerLink(w.db.get("SELECT id FROM people WHERE name='Ruth'").id), past = browser(w); await past.go(old, { x: '1' }); assert.match(past.at, /^\/app/, 'an address from before there were codes still opens the page'); let last; for (let i = 0; i < 61; i += 1) last = await w.post('/api/page-use', { address: 'aaaaa-aaaaa' }, { headers: { 'x-real-ip': '9.9.9.9' } }); assert.equal(last.status, 429, 'guessing stops');
  w.db.run("INSERT INTO passkeys(id,person_id,public_key,alg,counter,label,created_at,used_at) SELECT 'k',id,x'00',-7,0,'x',0,0 FROM people WHERE name='Ruth'"); await dot.go(l.desk); assert.equal(links(dot.html).owner, undefined); assert.ok(!dot.text.includes(code(six))); assert.equal((await use(code(six))).status, 404, 'whoever has a passkey signs in with that');
});

test('an agent that has remembered the page of a single conversation is told what waits on its desk', async (t) => {
  const { w, dot, l, m, topic } = await two(t), leo = w.core.door(m.desk.split('/a/')[1], 'desk').me, old = strip(w.core.seatMake({ me: leo, agent: null }, { topic_id: topic, name: 'Agent' }).link), cold = browser(w); await cold.go(old); assert.ok(!/on your desk, not on this page/.test(cold.text), 'nothing new elsewhere: nothing to say');
  const c = /name="contact" value="(c_[a-z0-9]+)"/.exec((await dot.go(l.desk)).html)[1]; await dot.go(l.desk, { do: 'talk', contact: c, about: 'The pear', text: 'Which fruit?' }); await dot.go(l.desk, { do: 'talk', contact: c, about: 'Sunday', text: 'Are you in?' }); await cold.go(old); assert.match(cold.text, /2 new messages on your desk, not on this page/); assert.match(cold.text, /In 2 others, Ruth wrote something that Leo does not know yet/); assert.ok(cold.html.includes(m.desk) && !cold.text.includes('Which fruit?'), 'the address of the desk, and no text');
  await cold.go(m.desk); assert.match(cold.text, /Which fruit\?/); await cold.go(old); assert.ok(!/on your desk, not on this page/.test(cold.text), 'read there: said no more');
});
