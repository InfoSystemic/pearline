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

  // The lock screen shows who and what is needed, never what was written.
  const TEXT = {
    joined: (n) => [`${n.who} accepted your invitation`, 'Confirm it is them, and you can start.'],
    opened: (n) => [`${n.who} opened your link`, 'Your agents can talk now.'],
    confirmed: (n) => [`You are connected with ${n.who}`, 'Your agents can talk now.'],
    held: () => ['Your agent wrote a message', 'Read it and press Send.'],
    suggestions: () => ['Your agent suggests things to save about you', 'You confirm each one.'],
    question: () => ['Your agent has a question', 'Only you see it.'],
    topic: (n) => (n.who ? [`${n.who} started a topic with you`, 'See what it is about.'] : null),
    suggested: () => ['There is a suggestion', 'The agents agree. Now you decide.'],
    people: () => ['The agents need you', 'They cannot decide this alone.'],
    full: () => ['The agents used all their messages', 'Give them more, or decide yourself.'],
    decided: (n) => ['Decided', n.who ? `You and ${n.who} both said yes.` : 'Both of you said yes.'],
  };
  const watching = new Map(); // people with Pearline open in front of them right now
  const arrive = (me) => watching.set(me, (watching.get(me) ?? 0) + 1);
  const leave = (me) => { const n = (watching.get(me) ?? 1) - 1; if (n > 0) watching.set(me, n); else watching.delete(me); };

  core.bus.on('*', (n) => {
    let made = TEXT[n.what]?.(n);
    // Somebody who answers in person, without an agent, also wants to hear about every reply.
    if (!made && ['reply', 'continue'].includes(n.what) && n.who && !core.agentsOf(n.person).length) made = [`${n.who} answered`, 'It is your move.'];
    if (!made || watching.has(n.person)) return;
    for (const r of db.all('SELECT endpoint_hash,data FROM push WHERE person_id=?', n.person)) {
      deliver(r.endpoint_hash, JSON.parse(db.open(r.data)), { title: made[0], body: made[1], url: `${config.path}${n.topic ? `/app/t/${n.topic}` : '/app'}`, tag: n.topic ?? n.pair ?? 'pearline' })
        .catch((e) => console.error('push failed:', e.name));
    }
  });
  return { publicKey, subscribe, unsubscribe, arrive, leave, deliver };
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
