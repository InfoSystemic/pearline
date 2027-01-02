// Tells people when Pearline needs them: notifications on phone and computer (Web Push), and the sign-in mail.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:tls';
import { sha } from './db.mjs';
import { need } from './core.mjs';

// Only the browsers' own push services. A made-up address must never make our server call somewhere else.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

/** Encrypts a push message for one browser (RFC 8291, aes128gcm). */
export function sealPush(plain, p256dh, auth, fixed = {}) {
  const ecdh = createECDH('prime256v1');
  if (fixed.privateKey) ecdh.setPrivateKey(fixed.privateKey); else ecdh.generateKeys();
  const ours = ecdh.getPublicKey(), theirs = Buffer.from(p256dh, 'base64url'), salt = fixed.salt ?? randomBytes(16);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(theirs), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const c = createCipheriv('aes-128-gcm', key, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(plain), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = ours.length;
  return Buffer.concat([head, ours, body]);
}

export function makePush({ db, core, config, fetch: doFetch = fetch }) {
  // One key pair for this server, made at the first start.
  let row = db.get("SELECT value FROM meta WHERE key='push'");
  if (!row) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    db.run("INSERT INTO meta(key,value) VALUES('push',?)", db.seal(JSON.stringify(privateKey.export({ format: 'jwk' }))));
    row = db.get("SELECT value FROM meta WHERE key='push'");
  }
  const jwk = JSON.parse(db.open(row.value)), signer = createPrivateKey({ key: jwk, format: 'jwk' });
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');

  const allowed = (endpoint) => { try { const u = new URL(endpoint); return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((h) => h.test(u.hostname)); } catch { return false; } };
  function subscribe(me, s) {
    need(s && typeof s.endpoint === 'string' && s.endpoint.length < 1500 && allowed(s.endpoint), 'This browser’s notification service is not supported.');
    need(/^[A-Za-z0-9_-]{80,100}$/.test(s.keys?.p256dh || '') && /^[A-Za-z0-9_-]{20,30}$/.test(s.keys?.auth || ''), 'The browser sent an incomplete answer.');
    db.run('INSERT OR REPLACE INTO push(endpoint_hash,person_id,data,created_at) VALUES(?,?,?,?)', sha(s.endpoint), me, db.seal(JSON.stringify({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } })), core.now());
    db.run('DELETE FROM push WHERE person_id=? AND endpoint_hash NOT IN (SELECT endpoint_hash FROM push WHERE person_id=? ORDER BY created_at DESC LIMIT 10)', me, me);
    return { on: true };
  }
  const unsubscribe = (me, endpoint) => { db.run('DELETE FROM push WHERE person_id=? AND endpoint_hash=?', me, sha(String(endpoint || ''))); return { on: false }; };

  async function deliver(hash, sub, payload) {
    const aud = new URL(sub.endpoint).origin, enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp: Math.floor(core.now() / 1000) + 12 * 3600, sub: config.contact || config.base })}`;
    const jwt = `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key: signer, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    const res = await doFetch(sub.endpoint, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), body: sealPush(JSON.stringify(payload), sub.keys.p256dh, sub.keys.auth),
      headers: { authorization: `vapid t=${jwt}, k=${publicKey}`, 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' },
    });
    if (res.status === 404 || res.status === 410) db.run('DELETE FROM push WHERE endpoint_hash=?', hash);
    return res.status;
  }

  const alone = (me) => !core.agentsOf(me).length && !core.desksOf(me).length; // somebody who answers in person wants to hear about every message
  // The lock screen shows who and what is needed, never what was written. People hear only of what needs them; everything else goes to their agent.
  const TEXT = {
    joined: (n) => [`${n.who} accepted your invitation`, 'Confirm it is them, and you can start.'],
    opened: (n) => [`${n.who} opened your link`, 'You are connected now. Your agents can write to each other.'],
    confirmed: (n) => [`You are connected with ${n.who}`, 'Your agents can write to each other now.'],
    held: () => ['Your agent wrote a message', 'Read it and press Send.'],
    suggestions: () => ['Your agent suggests things to save about you', 'You confirm each one.'],
    question: () => ['Your agent has a question', 'Only you see it.'],
    suggested: () => ['There is a suggestion', 'The agents agree. Now you decide.'],
    people: () => ['The agents need you', 'They cannot decide this alone.'],
    todo: (n) => (alone(n.person) || !core.wokenBy(n.person) ? ['Something is still open', 'You have taken something on, or somebody waits for your answer.'] : null),
    decided: (n) => ['Decided', n.who ? `You and ${n.who} both said yes.` : 'Both of you said yes.'],
  };
  // A contact the person has muted rings no phone either.
  const hushed = (n) => { const p = n.topic ? db.get('SELECT p.* FROM pairs p JOIN topics t ON t.pair_id=p.id WHERE t.id=?', n.topic) : n.pair ? db.get('SELECT * FROM pairs WHERE id=?', n.pair) : null; return core.quiet(p, n.person); };
  const watching = new Map(); // people with Pearline open in front of them right now
  const arrive = (me) => watching.set(me, (watching.get(me) ?? 0) + 1);
  const leave = (me) => { const n = (watching.get(me) ?? 1) - 1; if (n > 0) watching.set(me, n); else watching.delete(me); };

  core.bus.on('*', (n) => {
    let made = TEXT[n.what]?.(n);
    if (!made && ['reply', 'continue', 'topic'].includes(n.what) && n.who && alone(n.person)) made = [`${n.who} wrote to you`, 'Read it and answer when you like.'];
    if (!made || watching.has(n.person) || (!['held', 'question'].includes(n.what) && hushed(n))) return;
    push(n.person, made, n.topic ? `/app/t/${n.topic}` : '/app', n.topic ?? n.pair ?? 'pearline');
  });
  function push(who, [title, body], path, tag) {
    for (const r of db.all('SELECT endpoint_hash,data FROM push WHERE person_id=?', who)) {
      deliver(r.endpoint_hash, JSON.parse(db.open(r.data)), { title, body, url: `${config.path}${path}`, tag }).catch((e) => console.error('push failed:', e.name));
    }
  }
  // An agent that nothing can wake: if something has been lying in its inbox for ten minutes, its person hears of it, at most once in six hours.
  function nudge() {
    const t = core.now(), old = t - 600_000;
    for (const r of db.all("SELECT e.person_id AS who, e.pair_id AS pair, COUNT(*) AS n FROM events e WHERE e.what='message' AND e.detail IS NULL AND e.done_at IS NULL AND e.got_at IS NULL AND e.ack_at IS NULL AND e.seen_at IS NULL AND e.at<? AND e.at>? AND e.person_id IN (SELECT person_id FROM push) GROUP BY e.person_id, e.pair_id", old, t - 86_400_000)) {
      const p = core.pairOf(r.pair, r.who); if (alone(r.who) || core.quiet(p, r.who) || core.wokenBy(r.who, p) || watching.has(r.who)) continue;
      try { core.limit(`nudge:${r.who}`, 1, 21_600_000); } catch { continue; }
      push(r.who, [`${core.calls(core.pairOf(r.pair, r.who), r.who)}’s agent wrote to yours`, 'Ask your agent: “What is new in Pearline?”'], '/app', 'nudge');
    }
  }
  return { publicKey, subscribe, unsubscribe, arrive, leave, deliver, nudge };
}

/** Sends plain-text mail through one SMTP account over TLS. Without an account, sign-in by email stays off. */
export function makeMail(config) {
  if (config.mailDir) {
    mkdirSync(config.mailDir, { recursive: true });
    let n = 0;
    return { ready: true, async send(m) { writeFileSync(`${config.mailDir}/${String(n += 1).padStart(4, '0')}.json`, JSON.stringify(m)); } };
  }
  if (!config.smtp) return { ready: false, async send() { throw new Error('No mail account is set up.'); } };
  const { host, port, user, pass, from } = config.smtp;
  return {
    ready: true,
    async send({ to, subject, text }) {
      const line = (s) => String(s).replace(/[\r\n]+/g, ' ');
      const socket = connect({ host, port, servername: host, minVersion: 'TLSv1.2' });
      socket.setTimeout(15_000, () => socket.destroy(new Error('The mail server did not answer.')));
      let buffer = '', waiting = null;
      const failed = new Promise((_, no) => { socket.on('error', no); socket.on('close', () => no(new Error('The mail server closed the connection.'))); });
      failed.catch(() => {});
      socket.on('data', (d) => { buffer += d; const m = /^(\d{3}) [^\n]*\n/m.exec(buffer); if (m && waiting) { const w = waiting; waiting = null; buffer = ''; w(Number(m[1])); } });
      const answer = (want) => Promise.race([new Promise((r) => { waiting = r; }), failed]).then((code) => { if (Math.floor(code / 100) !== want) throw new Error(`The mail server said ${code}.`); });
      const say = async (s, want = 2) => { const got = answer(want); socket.write(`${s}\r\n`); await got; };
      try {
        await answer(2);
        await say(`EHLO ${config.rpId}`);
        await say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`);
        await say(`MAIL FROM:<${from}>`); await say(`RCPT TO:<${line(to)}>`); await say('DATA', 3);
        const body = text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
        await say([`From: Pearline <${from}>`, `To: <${line(to)}>`, `Subject: ${line(subject)}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${randomBytes(16).toString('hex')}@${config.rpId}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', 'Auto-Submitted: auto-generated', '', body, '.'].join('\r\n'));
        socket.write('QUIT\r\n');
      } finally { socket.end(); }
    },
  };
}
