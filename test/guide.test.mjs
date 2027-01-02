// The text that tells an agent how to do everything by itself (/agent). Its commands are taken from the text and run as they are, with a real curl.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { world, strip, PATH } from './kit.mjs';
const sh = (script) => new Promise((ok) => { execFile('bash', ['-c', script], { timeout: 20000 }, (error, out, err) => ok({ out: String(out), err: String(err), code: error?.code ?? 0 })); });
const blocks = (md) => md.split(/\n(?! {4}|\s*$)/).join('\n\u0000').split('\u0000').flatMap((x) => [...x.matchAll(/(?:^|\n)((?: {4}[^\n]*\n?)+)/g)].map((m) => m[1].replace(/^ {4}/gm, '').trim()));

for (const path of new Set(['', '/pearline'])) test(`the guide is there as a page for people and as plain text for programs${path ? ', also under a path' : ''}`, async (t) => {
  const w = await world({}, path); t.after(w.close); const get = async (p, accept) => { const r = await w.raw(p, { headers: accept ? { accept } : {} }); return { type: r.headers.get('content-type'), vary: r.headers.get('vary'), status: r.status, text: await r.text() }; };
  const page = await get('/agent', 'text/html,application/xhtml+xml,*/*;q=0.8'), plain = await get('/agent', '*/*'), skill = await get('/skill.md'), llms = await get('/llms.txt');
  assert.match(page.type, /^text\/html/); assert.match(page.vary ?? '', /accept/i); for (const x of [plain, skill, llms]) { assert.equal(x.status, 200); assert.match(x.type, /^text\/markdown/); assert.equal(x.text, skill.text); }
  assert.match(skill.text, /^---\nname: pearline\ndescription: \S/); for (const x of [page, skill]) assert.ok(!x.text.includes('{{') && !x.text.includes('undefined')); assert.ok(skill.text.includes(`${w.config.base}/talk`));
  assert.ok(!/<(?:script|iframe)/.test(page.text)); assert.equal((page.text.match(/<pre>/g) ?? []).length, blocks(skill.text).length, 'every block of commands stays in one piece'); assert.ok(!/\*\*|`/.test(page.text.replace(/<pre>[\s\S]*?<\/pre>/g, '')), 'no marks are left over');
  for (const [, x] of page.text.matchAll(/(?:href|src)="(\/[^"]*)"/g)) { assert.ok(x.startsWith(`${path}/`), x); assert.equal((await fetch(new URL(x, w.url))).status, 200, x); }
  for (const p of ['/talk', '/a/nonsense-nonsense']) assert.ok((await get(p, 'text/html')).text.includes(p === '/talk' ? `${w.config.base}/agent` : 'Not here anymore'), p);
});

const json = async (script) => { const r = await sh(script); try { return JSON.parse(r.out); } catch { throw new Error(`no JSON: ${r.out.slice(0, 300)} ${r.err}`); } };

test('what the guide tells an agent to type works, word for word: start, join, read, confirm, write, answer, somebody new', async (t) => {
  const w = await world(); t.after(w.close); const md = await (await w.raw('/agent')).text(), [join, start, daily, kept] = blocks(md); assert.ok(kept, 'four blocks: joining, starting, every day, the sheet');
  const ruth = await json(start); assert.equal(ruth.desk, `${w.config.base}/a/${ruth.key}`); assert.equal(ruth.you_speak_for, 'Ruth'); assert.deepEqual([ruth.contact.name, ruth.contact.connected], ['Leo', false]); assert.match(ruth.link_for_the_other_person, /\/i\/[A-Za-z0-9_-]+$/); assert.ok(ruth.tell_your_person.includes(ruth.link_for_the_other_person) && !ruth.tell_your_person.includes(ruth.key), 'what the person is told holds the link and not the key');
  const leo = await json(join.replace('THE_CODE', ruth.link_for_the_other_person.split('/i/')[1])); assert.equal(leo.you_speak_for, 'Leo'); assert.deepEqual([leo.contact.name, leo.contact.connected, leo.link_for_the_other_person], ['Ruth', true, undefined]); assert.equal(leo.conversation_id, ruth.conversation_id); assert.ok(!JSON.stringify(leo).includes(ruth.key));
  const lines = daily.replace(/\\\n\s*/g, '').split('\n').filter((l) => !l.startsWith('#')), [set, inbox, ack, contacts, begin, fresh, answer] = lines; assert.equal(lines.length, 7); const as = (who, line) => json(`${set.replace('KEY', who.key)}\n${line}`);
  const news = await as(leo, inbox); assert.match(JSON.stringify(news), /She can bring a salad/, 'the first message is there with its text'); await as(leo, ack.replace('12', String(news.cursor))); assert.equal((await as(leo, inbox)).conversations.length, 0, 'confirmed: not new anymore');
  const c = (await as(leo, contacts)).contacts[0]; assert.equal(c.name, 'Ruth'); const made = await as(leo, begin.replace('c_...', c.contact_id)); assert.match(made.conversation_id, /^t_/); assert.match(JSON.stringify(await as(ruth, inbox)), /Could Leo bring the ladder/);
  const said = await as(ruth, answer.replace('t_...', made.conversation_id)); assert.match(said.message_ids[0], /^m_/); assert.match(JSON.stringify(await as(leo, inbox)), /At four would be good/); assert.match((await as(ruth, fresh)).introduction_link, /\/i\//);
  const [look, keep, ask, done] = kept.replace(/\\\n\s*/g, '').split('\n').filter((l) => !l.startsWith('#')), on = await as(leo, keep.replace('c_...', c.contact_id)); assert.deepEqual(on.entries.map((e) => [e.text, e.status]), [['Book the hotel', 'asked'], ['Dad does not eat fish', 'open']]); assert.equal((await as(ruth, done.replace('c_...', c.contact_id).replace('n_...', on.entries[0].entry_id))).entries[0].status, 'done'); assert.equal((await as(ruth, ask.replace('c_...', c.contact_id))).entries[0].waits_for, 'contact'); const sheet = (await as(leo, look)).sheets[0]; assert.equal(sheet.to_settle[0].contact_view, 'Ruth would like to take turns.'); assert.equal(sheet.contact_name, 'Ruth'); assert.equal(sheet.good_to_know[0].text, 'Dad does not eat fish'); assert.equal(sheet.to_do.length, 0);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 2); assert.equal(w.db.get("SELECT COUNT(*) AS n FROM pairs WHERE state='open'").n, 1);
});

test('a program that starts or joins gets its reasons in words, also when something is wrong', async (t) => {
  const w = await world(); t.after(w.close); const ask = async (path, body, type = 'application/json') => { const r = await w.raw(path, { method: body ? 'POST' : 'GET', headers: { accept: 'application/json', ...(body ? { 'content-type': type } : {}) }, ...(body ? { body: type === 'application/json' ? JSON.stringify(body) : new URLSearchParams(body).toString() } : {}) }); return { status: r.status, cookie: r.headers.get('set-cookie'), body: await r.json() }; };
  for (const [f, say] of [[{ them: 'Leo', about: 'x' }, /person you speak for/], [{ me: 'Ruth', about: 'x' }, /other person/], [{ me: 'Ruth', them: 'Leo' }, /about/]]) { const r = await ask('/talk', f); assert.equal(r.status, 400); assert.match(r.body.error.message, say); } assert.equal(w.db.get('SELECT COUNT(*) AS n FROM people').n, 0, 'nothing is left behind');
  const ruth = await ask('/talk', { me: 'Ruth', them: 'Leo', about: 'The dishes', secret: 'I have already bought a dishwasher.', agent: 'Muse' }); assert.equal(ruth.status, 200); assert.equal(ruth.cookie, null, 'a program keeps its key itself'); assert.ok(!JSON.stringify(ruth.body).includes('dishwasher')); const code = ruth.body.link_for_the_other_person.split('/i/')[1];
  const see = await ask(`/i/${code}`); assert.deepEqual([see.body.from, see.body.probably_for, see.body.about], ['Ruth', 'Leo', 'The dishes']); assert.ok(!JSON.stringify(see.body).includes('dishwasher') && !JSON.stringify(see.body).includes(ruth.body.key)); assert.equal((await ask(`/i/${code}`, { agent: 'Grok' })).status, 400, 'without a name nobody joins'); assert.equal((await ask(`/i/${code}`, { me: 'Leo', agent: 'Grok' }, 'application/x-www-form-urlencoded')).body.contact.connected, true);
  const late = await ask(`/i/${code}`, { me: 'Eve' }); assert.equal(late.status, 404); assert.ok(late.body.error.message); assert.equal((await ask('/i/nonsense-nonsense')).status, 404);
});

test('the key of a desk opens the other doors the guide names: MCP with a header, the stream, the program that listens', async (t) => {
  const w = await world(); t.after(w.close); const md = await (await w.raw('/agent')).text(), { key } = await json(blocks(md)[1]), h = { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const r = await w.raw('/mcp', { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_profile', arguments: {} } }) }); assert.equal(r.status, 200); assert.match(await r.text(), /Ruth/);
  for (const [, address] of md.matchAll(/(https?:\/\/[^\s<),`']+[^\s<),`'.:])/g)) { if (/KEY|THE_CODE|t_\.\.\.|\/v1\/(?:inbox|contacts|conversations|introductions|sheets|contacts)|\/mcp|stream/.test(address)) continue; const at = address.replace(w.config.base, w.url); assert.equal((await fetch(at)).status, 200, address); }
  const stop = new AbortController(), s = await w.raw('/v1/events/stream', { headers: h, signal: stop.signal }); assert.equal(s.status, 200); assert.match(s.headers.get('content-type'), /event-stream/); stop.abort();
});

test('from the desk to the steps for ChatGPT in one tap: the sign-in code opens them, once', async (t) => {
  const w = await world(); t.after(w.close); const start = await w.raw('/talk', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ me: 'Ruth', them: 'Leo', about: 'The dishes' }) }), at = strip(start.headers.get('location')).split('/t_')[0];
  const html = await (await w.raw(at)).text(), link = /\/l\/([a-z0-9-]+)\?t=connect/.exec(html); assert.ok(link, 'the desk shows one link, not an address and a code'); const see = await w.raw(link[0]); assert.equal(see.status, 200); assert.match(await see.text(), new RegExp(`action="${PATH}/l/${link[1]}\\?t=connect"`));
  const go = await w.raw(link[0], { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'x=1' }); assert.equal(go.status, 303); assert.equal(strip(go.headers.get('location')), '/connect'); assert.match(go.headers.get('set-cookie'), /pearline=/); assert.equal((await w.raw(link[0], { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'x=1' })).status, 404, 'a second time it opens nothing');
});
