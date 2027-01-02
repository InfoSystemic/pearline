// How people sign in: a passkey (Face ID, fingerprint, device PIN), or a code by email if a mail account is set up.
import { createPublicKey, createHash, randomInt, scryptSync, timingSafeEqual, verify } from 'node:crypto';
import { newId, secret, sha } from './db.mjs';
import { DAY, Fail, HOUR, MIN, need, oneLine } from './core.mjs';

const SESSION = 60 * DAY;
const b64 = (v, what) => {
  need(typeof v === 'string' && v.length < 20_000 && /^[A-Za-z0-9_-]*$/.test(v), `${what} is not readable.`);
  return Buffer.from(v, 'base64url');
};
const same = (x, y) => x.length === y.length && timingSafeEqual(x, y);
const ALGS = { '-7': 'ES256', '-257': 'RS256', '-8': 'EdDSA' };

export function makeAuth({ db, core, config, mail }) {
  const { now, limit, act } = core;

  // ---- Sessions --------------------------------------------------------------------------------------------
  function openSession(personId, label) {
    const token = secret(32), t = now();
    db.run('INSERT INTO sessions(hash,person_id,label,created_at,seen_at,expires_at) VALUES(?,?,?,?,?,?)', sha(token), personId, String(label || 'Browser').slice(0, 80), t, t, t + SESSION);
    return token;
  }
  function session(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const s = db.get('SELECT * FROM sessions WHERE hash=? AND expires_at>?', sha(token), now());
    if (!s) return null;
    if (now() - s.seen_at > HOUR) {
      db.run('UPDATE sessions SET seen_at=?, expires_at=? WHERE hash=?', now(), now() + SESSION, s.hash);
      db.run('UPDATE people SET seen_at=? WHERE id=?', now(), s.person_id);
    }
    return s;
  }
  const closeSession = (token) => { if (token) db.run('DELETE FROM sessions WHERE hash=?', sha(token)); };

  // ---- One-time codes --------------------------------------------------------------------------------------
  function giveCode(kind, value, data, ms, personId = null) {
    db.run('INSERT OR REPLACE INTO codes(hash,kind,person_id,data,tries,expires_at) VALUES(?,?,?,?,0,?)', sha(`${kind}:${value}`), kind, personId, db.seal(JSON.stringify(data)), now() + ms);
  }
  function lookCode(kind, value) {
    const row = typeof value === 'string' && value.length < 300 ? db.get('SELECT * FROM codes WHERE hash=? AND kind=? AND expires_at>?', sha(`${kind}:${value}`), kind, now()) : null;
    return row ? { ...JSON.parse(db.open(row.data)), person: row.person_id } : null;
  }
  // Takes the code away in the same step, so it works once.
  function useCode(kind, value) {
    const found = lookCode(kind, value);
    if (found && !db.run('DELETE FROM codes WHERE hash=?', sha(`${kind}:${value}`)).changes) return null;
    return found;
  }

  function newPerson(name, email = null) {
    const n = db.get('SELECT COUNT(*) AS n FROM people').n;
    need(n < config.maxPeople, 'Pearline is full for the moment. Please come back in a few days.', 503, 'full');
    const id = newId('p'), t = now();
    db.run('INSERT INTO people(id,name,email,created_at,seen_at) VALUES(?,?,?,?,?)', id, name, email, t, t);
    return id;
  }

  // ---- Passkeys (WebAuthn) ---------------------------------------------------------------------------------
  function passkeyNew({ me, name, link, ip }) {
    limit(`signup:${ip}`, 30, HOUR);
    let data;
    if (me) data = { add: me, name: core.nameOf(me) };
    else if (link) {
      const found = lookCode('device', link);
      need(found, 'This link has expired. Make a new one on your other device.', 404, 'link_gone');
      data = { add: found.person, name: core.nameOf(found.person), link };
    } else data = { name: oneLine(name, 40, 'Your name') };
    const challenge = secret(32), handle = secret(16);
    giveCode('pk-new', challenge, data, 10 * MIN);
    return {
      challenge, rp: { id: config.rpId, name: 'Pearline' }, user: { id: handle, name: data.name, displayName: data.name },
      pubKeyCredParams: Object.keys(ALGS).map((alg) => ({ type: 'public-key', alg: Number(alg) })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, attestation: 'none', timeout: 120_000,
      excludeCredentials: data.add ? db.all('SELECT id FROM passkeys WHERE person_id=?', data.add).map((k) => ({ type: 'public-key', id: k.id })) : [],
    };
  }

  // Checks that hold for both making and using a passkey.
  function clientData(raw, type) {
    let c;
    try { c = JSON.parse(raw.toString('utf8')); } catch { throw new Fail('The passkey answer is not readable.'); }
    need(c.type === type && c.origin === config.origin && c.crossOrigin !== true, 'This passkey answer belongs to another page.', 400, 'wrong_origin');
    return c;
  }
  function authData(raw) {
    need(raw.length >= 37 && same(raw.subarray(0, 32), createHash('sha256').update(config.rpId).digest()), 'This passkey belongs to another site.', 400, 'wrong_site');
    const flags = raw[32];
    need((flags & 1) && (flags & 4), 'Your device did not confirm it is you.', 400, 'not_verified');
    return { flags, counter: raw.readUInt32BE(33) };
  }

  function passkeyMake({ id, client, auth, key, alg, label }) {
    const clientRaw = b64(client, 'The passkey answer'), authRaw = b64(auth, 'The passkey answer');
    const c = clientData(clientRaw, 'webauthn.create'), a = authData(authRaw);
    need(a.flags & 64, 'The passkey is missing in the answer.');
    need(ALGS[String(alg)], 'This kind of passkey is not supported.');
    // The credential id sits inside the signed part; it has to be the one we store.
    const idLen = authRaw.readUInt16BE(53), idRaw = authRaw.subarray(55, 55 + idLen);
    need(idLen > 0 && idLen <= 1023 && idRaw.toString('base64url') === id, 'The passkey answer does not fit together.');
    const spki = b64(key, 'The passkey');
    try { createPublicKey({ key: spki, format: 'der', type: 'spki' }); } catch { throw new Fail('The passkey is not readable.'); }
    const data = useCode('pk-new', c.challenge); // used up by the first try, right or wrong
    need(data, 'That took too long. Please try again.', 400, 'expired');
    return act(() => {
      need(!db.get('SELECT 1 AS x FROM passkeys WHERE id=?', id), 'This passkey is already in use.', 409);
      if (data.link) need(useCode('device', data.link), 'This link was already used.', 409, 'link_gone');
      const personId = data.add ?? newPerson(data.name), t = now();
      need(core.person(personId), 'This account no longer exists.', 404);
      db.run('INSERT INTO passkeys(id,person_id,public_key,alg,counter,label,created_at,used_at) VALUES(?,?,?,?,?,?,?,?)', id, personId, spki, Number(alg), a.counter, String(label || 'This device').slice(0, 60), t, t);
      db.run("DELETE FROM doors WHERE person_id=? AND kind='owner'", personId); // from now on only they open their page, not whoever has the address
      return { person: personId, isNew: !data.add };
    });
  }

  function passkeyAsk({ ip }) {
    limit(`signin:${ip}`, 60, HOUR);
    const challenge = secret(32);
    giveCode('pk-use', challenge, {}, 10 * MIN);
    return { challenge, rpId: config.rpId, userVerification: 'required', timeout: 120_000, allowCredentials: [] };
  }
  function passkeyUse({ id, client, auth, signature }) {
    const clientRaw = b64(client, 'The passkey answer'), authRaw = b64(auth, 'The passkey answer'), sig = b64(signature, 'The passkey answer');
    const c = clientData(clientRaw, 'webauthn.get'), a = authData(authRaw);
    need(useCode('pk-use', c.challenge), 'That took too long. Please try again.', 400, 'expired');
    return act(() => {
      const k = typeof id === 'string' ? db.get('SELECT * FROM passkeys WHERE id=?', id) : null;
      need(k, 'Pearline does not know this passkey. Create an account first.', 404, 'unknown_passkey');
      const signed = Buffer.concat([authRaw, createHash('sha256').update(clientRaw).digest()]);
      let ok = false;
      try { ok = verify(k.alg === -8 ? null : 'sha256', signed, { key: Buffer.from(k.public_key), format: 'der', type: 'spki' }, sig); } catch { ok = false; }
      need(ok, 'This passkey could not be checked.', 401, 'bad_signature');
      need(a.counter === 0 && k.counter === 0 ? true : a.counter > k.counter, 'This passkey looks copied. Please use another way in.', 401, 'copied');
      db.run('UPDATE passkeys SET counter=?, used_at=? WHERE id=?', a.counter, now(), k.id);
      return { person: k.person_id };
    });
  }
  const passkeys = (me) => db.all('SELECT id,label,created_at,used_at FROM passkeys WHERE person_id=? ORDER BY created_at', me);
  function removePasskey(me, id) {
    const n = db.get('SELECT COUNT(*) AS n FROM passkeys WHERE person_id=?', me).n;
    need(n > 1 || core.person(me).email, 'This is your only way in. Add another device first.', 409);
    db.run('DELETE FROM passkeys WHERE id=? AND person_id=?', String(id), me);
    return passkeys(me);
  }

  // ---- A second device -------------------------------------------------------------------------------------
  function deviceLink(me) {
    limit(`device:${me}`, 20, DAY);
    const token = secret(18);
    giveCode('device', token, {}, 10 * MIN, me);
    return { link: `${config.base}/d/${token}`, minutes: 10 };
  }
  function peekDevice(token) {
    const found = lookCode('device', token);
    need(found, 'This link has expired. Make a new one on your other device.', 404, 'link_gone');
    return { name: core.nameOf(found.person) };
  }

  // ---- A code by email -------------------------------------------------------------------------------------
  const address = (v) => {
    const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
    need(e.length <= 200 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(e), 'Please check the email address.');
    return e;
  };
  async function emailStart({ email, me, ip }) {
    need(mail.ready, 'Email sign-in is not set up.', 404);
    const to = address(email);
    limit(`mail-ip:${ip}`, 20, HOUR); limit(`mail:${to}`, 5, HOUR, 'We have sent several codes already. Please wait an hour.');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    db.run('DELETE FROM codes WHERE hash=?', sha(`mail:${to}`));
    giveCode('mail', to, { code: sha(`${to}:${code}`), me: me ?? null }, 10 * MIN);
    await mail.send({ to, subject: `${code} is your Pearline code`, text: `Your code for Pearline: ${code}\n\nIt works for ten minutes. If you did not ask for it, you can ignore this message.\n\n${config.base}` });
    return { sent: true };
  }
  function emailFinish({ email, code, name, me, ip }) {
    const to = address(email);
    limit(`mail-try:${ip}`, 60, HOUR);
    // Counting the try must survive a wrong code, so it happens outside the transaction below.
    const row = db.get("UPDATE codes SET tries=tries+1 WHERE hash=? AND kind='mail' AND expires_at>? RETURNING tries,data", sha(`mail:${to}`), now());
    need(row && row.tries <= 5, 'This code no longer works. Ask for a new one.', 400, 'expired');
    const data = JSON.parse(db.open(row.data));
    need(typeof code === 'string' && same(Buffer.from(sha(`${to}:${code.replace(/\D/g, '')}`)), Buffer.from(data.code)) && data.me === (me ?? null), 'That is not the code we sent.', 400, 'wrong_code');
    return act(() => {
      const known = db.get('SELECT id FROM people WHERE email=?', to);
      if (me) {
        need(!known || known.id === me, 'Another account uses this address.', 409);
        db.run('UPDATE people SET email=? WHERE id=?', to, me);
        db.run('DELETE FROM codes WHERE hash=?', sha(`mail:${to}`));
        return { person: me, isNew: false };
      }
      if (!known && !name) return { needsName: true };
      db.run('DELETE FROM codes WHERE hash=?', sha(`mail:${to}`));
      return known ? { person: known.id, isNew: false } : { person: newPerson(oneLine(name, 40, 'Your name'), to), isNew: true };
    });
  }

  // ---- A name and a password, for demo accounts only ----------------------------------------------------------
  // Whoever reviews an app for a directory has to get in without a phone, a mailbox or a passkey. The file lists such accounts: {"login": {"person": "p_...",
  // "salt": "...", "hash": "..."}}. People who use Pearline never have a password.
  const demo = () => { const r = config.review?.(); return r && typeof r === 'object' ? r : null; }, NO = { salt: '00', hash: '00'.repeat(32) };
  const passwordOn = () => !!demo() && Object.keys(demo()).length > 0;
  function passwordUse({ login, password, ip }) {
    need(passwordOn(), 'Not found.', 404); limit(`password:${ip}`, 20, HOUR); limit('password', 200, HOUR);
    const name = String(login ?? '').trim().toLowerCase().slice(0, 80), a = Object.hasOwn(demo(), name) ? demo()[name] : null, { salt, hash } = a ?? NO;
    const ok = same(scryptSync(String(password ?? '').slice(0, 200), Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
    need(a && ok && core.person(a.person), 'This name and password do not fit.', 401, 'wrong_password');
    return { person: a.person };
  }

  const sessions = (me, current) => db.all('SELECT hash,label,created_at,seen_at FROM sessions WHERE person_id=? ORDER BY seen_at DESC', me)
    .map((s) => ({ id: s.hash.slice(0, 16), label: s.label, created_at: s.created_at, seen_at: s.seen_at, current: s.hash === current }));
  const signOutOthers = (me, current) => { db.run('DELETE FROM sessions WHERE person_id=? AND hash<>?', me, current); return sessions(me, current); };

  // Somebody who starts right away, without a passkey. This browser remembers them; they can add a passkey later.
  const newGuest = (name) => newPerson(oneLine(name, 40, 'Your name'));

  return { passwordOn, passwordUse, newGuest, openSession, session, closeSession, sessions, signOutOthers, giveCode, lookCode, useCode, passkeyNew, passkeyMake, passkeyAsk, passkeyUse, passkeys, removePasskey, deviceLink, peekDevice, emailStart, emailFinish };
}
