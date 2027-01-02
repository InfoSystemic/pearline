// The listener program against a real server: it wakes an agent at once, groups what comes together, survives breaks, and does nothing twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { met } from './kit.mjs';
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
// A stand-in for an agent: fetches what is new, notes it down, answers or not, confirms.
const AGENT = `import { appendFileSync } from 'node:fs'; let task = ''; for await (const d of process.stdin) task += d;
const at = process.env.PEARLINE_API, h = { authorization: 'Bearer ' + process.env.PEARLINE_KEY, 'content-type': 'application/json' }, u = await (await fetch(at + '/inbox', { headers: h })).json(), how = process.argv[3];
appendFileSync(process.argv[2], JSON.stringify({ task: task.length > 500, texts: u.conversations.flatMap((c) => c.new_messages.map((m) => m.text)) }) + '\\n'); if (how === 'crash') process.exit(3);
if (how === 'answer') for (const c of u.conversations) await fetch(at + '/conversations/' + c.conversation_id + '/messages', { method: 'POST', headers: h, body: JSON.stringify({ text: 'Got ' + c.new_messages.length }) });
await fetch(at + '/inbox/ack', { method: 'POST', headers: h, body: JSON.stringify({ cursor: u.cursor }) }); console.log(how === 'quiet' ? 'NOTHING' : 'Ruth wrote.');`;
async function desk(t) {
  const m = await met(t), dir = mkdtempSync(join(tmpdir(), 'pearline-listen-')), log = join(dir, 'log'), told = join(dir, 'told'); writeFileSync(join(dir, 'agent.mjs'), AGENT); writeFileSync(log, ''); writeFileSync(told, ''); t.after(() => rmSync(dir, { recursive: true, force: true }));
  await m.settle(m.hermes); const code = (await m.leo.ok('setup-code')).code, kids = []; t.after(() => kids.forEach((k) => k.kill('SIGKILL')));
  const go = (args, how = 'answer') => { const script = new URL('../listen/pearline-listen.mjs', import.meta.url).pathname, k = spawn('node', [script, ...args, ...(args.includes('--hook') ? [] : ['--run', `node ${join(dir, 'agent.mjs')} ${log} ${how}`, '--tell', `tee -a ${told}`])], { env: { ...process.env, PEARLINE_URL: m.w.config.base.replace('localhost', '127.0.0.1'), XDG_CONFIG_HOME: dir } }); k.text = ''; for (const s of [k.stdout, k.stderr]) s.on('data', (d) => { k.text += d; }); k.done = new Promise((r) => { k.on('exit', r); }); kids.push(k); return k; };
  const runs = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)), until = async (f, ms = 15_000) => { for (const t0 = Date.now(); !f();) { if (Date.now() - t0 > ms) throw new Error(`waited in vain. ${kids.map((k) => k.text).join('\n')}`); await pause(25); } };
  return { ...m, dir, code, go, runs, until, told: () => readFileSync(told, 'utf8') };
}
test('woken within a second or two, once for what comes together, and its person hears the result', async (t) => {
  const { dot, start, go, code, runs, until, told, dir, w } = await desk(t), k = go([code]); await until(() => /Listening/.test(k.text)); await until(() => w.core.wokenBy(w.db.get("SELECT person_id AS p FROM agents WHERE name='Hermes'").p) === 'listener'); const t0 = Date.now(), c = await start(dot, 'T', 'One'); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'Two' }); await until(() => /Done\./.test(k.text)); assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
  assert.deepEqual(runs(), [{ task: true, texts: ['One', 'Two'] }]); assert.equal((await dot.ok('list_unread')).conversations[0].new_messages[0].text, 'Got 2'); assert.equal(told(), 'Ruth wrote.'); assert.equal((await dot.ok('get_delivery_status', { message_id: c.message_ids[0] })).delivery.state, 'answered');
  const conf = join(dir, 'pearline'), f = join(conf, `${new URL(w.config.base).host.replace('localhost', '127.0.0.1').replace(/[^a-z0-9.-]/gi, '_')}.json`); assert.equal(statSync(f).mode & 0o777, 0o600); assert.ok(JSON.parse(readFileSync(f, 'utf8')).done > 0);
  k.kill('SIGKILL'); await k.done; await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'While off' }); const again = go([]); await until(() => runs().length === 2); await until(() => /Done\./.test(again.text)); assert.deepEqual(runs()[1].texts, ['While off'], 'what came in the meantime, and nothing twice');
  await w.restart(); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'After a restart of the server' }).catch(() => dot.ok('send_message', { conversation_id: c.conversation_id, text: 'After a restart of the server' })); await until(() => runs().length === 3); assert.deepEqual(runs()[2].texts, ['After a restart of the server']);
});
test('an agent that breaks down is started again, and the messages are still there', async (t) => {
  const { dot, start, go, code, runs, until, hermes } = await desk(t), k = go([code], 'crash'); await until(() => /Listening/.test(k.text)); await start(dot, 'T', 'Important'); await until(() => runs().length >= 2); k.kill('SIGKILL'); await k.done; assert.ok(runs().every((r) => r.texts[0] === 'Important')); assert.match(k.text, /Not finished \(it ended with code 3\)/); const once = go(['--once'], 'quiet'); assert.equal(await once.done, 0, once.text); assert.ok(!/For you/.test(once.text), 'nothing to tell is not told'); assert.equal((await hermes.ok('list_unread')).conversations.length, 0); assert.equal(await go(['--once']).done, 0);
});
test('passed on to a program on this computer, signed, with the id of the event; and it stops when the access is taken away', async (t) => {
  const { dot, start, go, code, until, leo } = await desk(t), got = [], secret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`, srv = createServer((q, s) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { got.push({ b, h: q.headers }); s.writeHead(got.length === 1 ? 500 : 202); s.end(); }); }); await new Promise((r) => { srv.listen(0, '127.0.0.1', r); }); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const k = go([code, '--hook', `http://127.0.0.1:${srv.address().port}/webhooks/pearline`, '--secret', secret, '--bearer', 'tok']); await until(() => /Listening/.test(k.text)); await start(dot, 'T', 'Private words'); await until(() => got.length >= 2 && /Done\./.test(k.text)); assert.equal(got[0].h['webhook-id'], got[1].h['webhook-id'], 'the same id when it is tried again'); for (const g of got) { assert.equal(g.h['webhook-signature'], `v1,${createHmac('sha256', Buffer.alloc(32, 7)).update(`${g.h['webhook-id']}.${g.h['webhook-timestamp']}.${g.b}`).digest('base64')}`); assert.ok(!g.b.includes('Private words')); } assert.equal(got[1].h.authorization, 'Bearer tok');
  const a = (await leo.ok('home')).agents.find((x) => x.name === 'My agent'); await leo.ok('disconnect', { agent_id: a.id }); assert.equal(await k.done, 1); assert.match(k.text, /connection was ended in Pearline/); assert.equal(await go(['--hook', 'http://example.com/x']).done, 1, 'not to an open address in the clear');
});
