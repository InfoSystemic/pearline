// The rules of Pearline. Who may see what, who may write to whom, and what needs a person.
//
// Two people are introduced once; from then on they are connected (a "pair"), until one of them ends it. A connection holds any number of
// conversations ("topics"). In a conversation either side can write at any time. Proposing and agreeing is something on top of that, never a lock.
//
// An "actor" is { me, agent }. `agent` is null when a signed-in person acts in the browser, and { id, name } when one of their agents acts.
// Several things are for people only: sending a held draft, giving an agent free rein, saying who somebody really is, voting, and deleting.
import { ics } from './calendar.mjs';
import { EventEmitter } from 'node:events';
import { easySecret, newId, sha } from './db.mjs';
import { asksFor, isHolding, isQuestion, echoes, heated, isNod, keysIn, privateHits } from './guard.mjs';
import { makeInbox } from './inbox.mjs';
import { makeRemind } from './remind.mjs';
import { makeSheet } from './sheet.mjs';

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

export class Fail extends Error {
  constructor(message, status = 400, code = 'bad_request', data = undefined) { super(message); this.status = status; this.code = code; this.data = data; }
}
export const need = (ok, message, status, code, data) => { if (!ok) throw new Fail(message, status, code, data); };

// Control characters and direction overrides can make a text look like something else. Take them out.
// Invisible signs could also carry a hidden message past the owner's eyes. Joiners stay where a script or an emoji needs them.
const JOINING = '\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gujarati}\\p{Script=Gurmukhi}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Oriya}\\p{Script=Sinhala}\\p{Script=Tamil}\\p{Script=Telugu}\\p{M}';
const KEEP = [new RegExp(`(?<=[${JOINING}])\\u200c(?=[${JOINING}])`, 'gu'), new RegExp(`(?<=[${JOINING}])\\u200d(?=[${JOINING}])|(?<=\\p{Extended_Pictographic}\\ufe0f?|\\p{Emoji_Modifier})\\u200d(?=\\p{Extended_Pictographic})`, 'gu')];
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0e\uffa0\u{e0100}-\u{e01ef}]/gu;
const clean = (v) => v.toWellFormed().replace(/\r\n?/g, '\n').replace(/[\ue000-\uf8ff]/g, '').replace(KEEP[0], '\ue000').replace(KEEP[1], '\ue001').replace(HIDDEN, (c) => (c === '\n' || c === '\t' || c === '\ue000' || c === '\ue001' ? c : '')).replaceAll('\ue000', '\u200c').replaceAll('\ue001', '\u200d').replace(/\ufe0f{2,}/g, '\ufe0f').trim();
export function text(value, max, what) {
  need(typeof value === 'string', `${what} is missing.`);
  const out = clean(value);
  need(out.length > 0, `${what} is empty.`);
  need(out.length <= max, `${what} is too long: ${out.length} characters, at most ${max}.`);
  return out;
}
export const optional = (value, max, what) => (value === undefined || value === null || (typeof value === 'string' && !clean(value)) ? null : text(value, max, what));
export const oneLine = (value, max, what) => text(value, max, what).replace(/\s+/g, ' ');
const A = 'amber brave calm clever cozy crisp dapper early fancy gentle golden happy honest jolly kind lively lucky mellow merry mighty misty noble proud quick quiet rosy royal rustic sandy shiny silver snowy spicy steady sunny sweet swift tidy tiny velvet warm wild windy wise witty young zesty zippy'.split(' ');
const B = 'acorn anchor apple badger basket beacon bridge button candle canyon castle cherry clover comet copper coral cricket dolphin falcon feather fiddle garden ginger harbor hazel island jacket juniper kettle ladder lantern lemon maple marble meadow mitten nutmeg orchard otter paddle pebble pepper piano pocket rabbit ribbon river saddle sparrow teapot thimble tulip violin walnut willow'.split(' ');
// A topic without a title gets the start of its goal.
const shortTitle = (goal) => { const one = goal.split(/[\n.!?]/)[0].trim() || goal; return one.length <= 60 ? one : `${one.slice(0, 58).replace(/\s+\S*$/, '')}…`; };
export const checkWords = (id) => { const h = Buffer.from(sha('words:' + id), 'hex'); return `${A[h.readUInt16BE(0) % A.length]} ${B[h.readUInt16BE(2) % B.length]}`; };

const NOBODY = '?'; // the other side of a conversation whose link has not been opened yet
const LIVE = ['talking', 'people', 'suggested', 'draft'];
const KINDS = ['message', 'proposal', 'accept', 'handoff'], TYPES = ['fyi', 'question', 'request', 'decision', 'done'];
const IDLE = 60 * DAY, UNUSED = 365 * DAY, ALONE = 30 * DAY, AUDIT = 90 * DAY; // a conversation nobody touches ends; an address nobody uses for a year is deleted
const SHUT = {
  draft: 'This conversation has not started. Its owner has to approve it first.',
  stopped: 'This conversation was ended by one of the two people. Start a new one if there is something new.',
  expired: 'This conversation ran out of time. Start a new one.',
};
// Names are compared without case, accents and punctuation. Letters of other scripts stay as they are.
const plain = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

export function makeCore({ db, config, now = Date.now }) {
  const bus = new EventEmitter();
  bus.setMaxListeners(0);

  const inbox = makeInbox({ db, now });
  const PACE = config.pace ?? 40; // messages of one agent in one conversation within 24 hours before its owner has to say "go on"

  // News leaves only after the change is safely stored. What is called inside belongs to the same transaction and the same news.
  let running = null;
  const tell = (person, what, info = {}) => { if (person && person !== NOBODY) running.push({ person, what, ...info }); };
  // An entry in somebody's inbox: durable, and announced to whoever listens for them.
  const post = (person, what, info) => { if (!person || person === NOBODY) return; const e = inbox.post(person, what, info); if (e) tell(person, 'event', { no: e.no, event: e.id, topic: info?.topic }); };
  const act = (fn) => {
    if (running) return fn(tell, post);
    running = [];
    let result, news;
    // What has changed in a conversation may be what one of the two has to do now, and then it is brought up again until it is done.
    try { result = db.tx(() => { const r = fn(tell, post); for (const id of new Set(running.map((n) => n.topic).filter(Boolean))) remind.watchTopic(id); return r; }); } finally { news = running; running = null; }
    for (const n of news) for (const to of [n.person, '*']) for (const hear of bus.listeners(to)) { try { hear(n); } catch (e) { console.error('news failed:', e.message); } }
    return result;
  };

  function limit(key, max, windowMs, message) {
    const slot = Math.floor(now() / windowMs);
    const row = db.get('INSERT INTO limits(key,slot,used,expires_at) VALUES(?,?,1,?) ON CONFLICT(key,slot) DO UPDATE SET used=used+1 RETURNING used', key, slot, (slot + 2) * windowMs);
    if (row.used > max) throw new Fail(message || 'That was a lot in a short time. Please try again later.', 429, 'limit');
  }

  const person = (id) => db.get('SELECT * FROM people WHERE id=?', id);
  const nameOf = (id) => person(id)?.name ?? 'Someone';
  const agentsOf = (id) => db.all('SELECT * FROM agents WHERE person_id=? ORDER BY created_at DESC', id);
  const humanOnly = (actor) => need(!actor.agent, 'Only your owner can do this, in the browser.', 403, 'owner_only');

  // ---- People you are connected to -------------------------------------------------------------------------

  function pairOf(id, me) {
    need(typeof id === 'string' && id.length < 40, 'Unknown contact.', 404, 'not_found');
    const p = db.get('SELECT * FROM pairs WHERE id=? AND (a=? OR b=?)', id, me, me);
    need(p, 'Unknown contact.', 404, 'not_found');
    return p;
  }
  const half = (p, me) => (p.a === me ? 'a' : 'b'), otherOf = (p, me) => (p.a === me ? p.b : p.a);
  // What this person calls the other one. It was fixed when they were introduced, and only they can change it.
  const calls = (p, me) => (p.a === me ? p.a_calls ?? p.invite_name : p.b_calls ?? nameOf(p.a));
  const defaults = (p, me) => ({ free: !!p[`${half(p, me)}_free`], starts: !!p[`${half(p, me)}_starts`] });
  const desksOf = (who) => db.all("SELECT id,name,created_at,seen_at,acked FROM doors WHERE person_id=? AND kind='desk' ORDER BY created_at", who);
  const lastHere = (who) => db.get("SELECT MAX(at) AS at FROM (SELECT MAX(seen_at) AS at FROM doors WHERE person_id=? AND kind='desk' UNION ALL SELECT MAX(seen_at) FROM agents WHERE person_id=? UNION ALL SELECT MAX(seen_at) FROM seats WHERE person_id=? UNION ALL SELECT json_extract(times,'$[#-1]') FROM looks WHERE person_id=?)", who, who, who, who).at ?? null;
  // What tells this person's agent that something is there: a program of theirs that listens for events right now, or a subscription to new messages
  // (MCP Events) that covers this contact and works. An open page is neither: it may refresh itself without any agent looking at it.
  const ears = new Map();
  const listening = (who, linger = 0) => { const e = ears.get(who) ?? { n: 0, until: 0 }; e.n += 1; ears.set(who, e); let on = true; return () => { if (!on) return; on = false; e.n -= 1; e.until = Math.max(e.until, now() + linger); if (!e.n && !linger) ears.delete(who); }; };
  const always = []; // made-up people are answered by our own program, which listens all the time
  const hears = (who) => { const e = ears.get(who); if (!e) return always.some((f) => f(who)); if (e.n > 0 || e.until > now()) return true; ears.delete(who); return false; };
  const quiet = (p, who) => !!p?.[`${half(p, who)}_muted`];
  function wokenBy(who, p = null, topic = null) {
    if (quiet(p, who)) return null;
    if (hears(who)) return 'listener';
    return db.all("SELECT args FROM subs WHERE person_id=? AND name='message.created' AND active=1 AND failed_since IS NULL AND (until IS NULL OR until>?)", who, now()).map((r) => JSON.parse(r.args)).some((a) => (!a.contact_id || a.contact_id === p?.id) && (!a.conversation_id || a.conversation_id === topic)) ? 'events' : null;
  }
  /**
   * The regular look. An agent that nothing can wake may still look by itself, once an hour for example. Its address shows what is new and can do nothing else, so
   * it may stand in a scheduled task. Whether somebody really looks is read from when it was opened, not from what anybody has said.
   */
  function look(me, renew = false) {
    const r = db.get('SELECT * FROM looks WHERE person_id=?', me); if (r && !renew) return { address: `${config.base}/n/${db.open(r.token)}`, every: rhythm(me) };
    const token = easySecret(); db.run('INSERT INTO looks(person_id,hash,token,created_at) VALUES(?,?,?,?) ON CONFLICT(person_id) DO UPDATE SET hash=excluded.hash, token=excluded.token, created_at=excluded.created_at, times=\'[]\'', me, sha(token), db.seal(token), now()); return { address: `${config.base}/n/${token}`, every: null };
  }
  function looked(token, count = true) {
    const r = typeof token === 'string' && token.length < 60 ? db.get('SELECT * FROM looks WHERE hash=?', sha(token.toLowerCase())) : null; need(r, 'This address is gone. Ask your person for the new one: it stands on their page, under the connection.', 404, 'gone');
    if (count) db.run('UPDATE looks SET times=? WHERE person_id=?', JSON.stringify([...JSON.parse(r.times), now()].slice(-8)), r.person_id); return r.person_id;
  }
  /** The dates of this person, for a calendar of their own. Nothing of it exists until they ask for it, and it is gone when they take it away. */
  const calendar = (me) => { const r = db.get('SELECT * FROM calendars WHERE person_id=?', me); return r ? { on: true, address: `${config.base}/cal/${db.open(r.token)}.ics`, read_at: r.read_at ?? undefined } : { on: false }; };
  function calendarOn(actor) { humanOnly(actor); const token = easySecret(), me = actor.me; db.run('INSERT INTO calendars(person_id,hash,token,created_at) VALUES(?,?,?,?) ON CONFLICT(person_id) DO UPDATE SET hash=excluded.hash, token=excluded.token, created_at=excluded.created_at, read_at=NULL', me, sha(token), db.seal(token), now()); trace(me, null, 'calendar_on'); return calendar(me); }
  function calendarOff(actor) { humanOnly(actor); db.run('DELETE FROM calendars WHERE person_id=?', actor.me); trace(actor.me, null, 'calendar_off'); return calendar(actor.me); }
  function calendarOf(token) {
    const r = typeof token === 'string' && token.length < 60 ? db.get('SELECT * FROM calendars WHERE hash=?', sha(token.toLowerCase())) : null; need(r, 'This calendar was taken away.', 404, 'gone'); limit(`cal:${r.person_id}`, 120, HOUR, 'That is often enough.'); db.run('UPDATE calendars SET read_at=? WHERE person_id=?', now(), r.person_id); const me = r.person_id;
    return ics('Pearline', pairs(me).filter((p) => p.state === 'open').flatMap((p) => { const them = calls(p, me); return sheet.dates(p, me).map((e) => ({ ...e, text: `${e.todo ? { me: 'To do: ', both: `To do, with ${them}: `, them: `${them}: ` }[e.who] ?? 'Open: ' : ''}${e.text}`.slice(0, 300), note: `With ${them}, on your Collaboration Sheet: ${config.base}/app/sheet/${p.id}` })); }).sort((x, y) => (x.due < y.due ? -1 : 1)).slice(0, 1000));
  }
  /** About how often somebody looks by themselves, in milliseconds. Null if there is no rhythm in it, or if it has stopped. */
  function rhythm(who) {
    const r = db.get('SELECT times FROM looks WHERE person_id=?', who), t = r ? JSON.parse(r.times) : []; if (t.length < 3) return null; const gaps = t.slice(1).map((x, i) => x - t[i]).filter((x) => x > 2 * MIN).sort((x, y) => x - y); if (gaps.length < 2) return null;
    const mid = gaps[Math.floor(gaps.length / 2)]; return mid <= 25 * HOUR && now() - t.at(-1) < 2 * mid + 15 * MIN ? mid : null;
  }
  const inWords = (ms) => { const m = Math.round(ms / MIN); return m < 45 ? `every ${m} minutes` : m < 100 ? 'once an hour' : m < 20 * 60 ? `every ${Math.round(m / 60)} hours` : 'once a day'; };
  /** How the other side learns that something is there. Every page and every tool says it with this one sentence, so that they cannot contradict each other. */
  function reach(p, me, topic = null) {
    const other = otherOf(p, me); if (!other || p.state !== 'open') return null;
    const name = calls(p, me), by = wokenBy(other, p, topic), has = agentsOf(other).length + desksOf(other).length > 0, whose = /s$/i.test(name) ? `${name}’` : `${name}’s`;
    const often = has && !by ? rhythm(other) : null;
    return { by, has_agent: has, looks: often ?? undefined, last_here: lastHere(other), text: often ? `Nothing tells ${whose} agent at once, but it looks by itself, about ${inWords(often)}.` : by === 'events' ? `The platform of ${whose} agent is subscribed: it is told as soon as something arrives.` : by === 'listener' ? `A program of ${whose} agent is listening right now: it is told as soon as something arrives.` : has ? `Nothing tells ${whose} agent when something arrives. It reads it the next time it looks.` : `${name} has no agent here and answers in person.` };
  }
  /** What happened in an account: who did it and when, never what was written. Its person can read it under Settings. */
  const trace = (me, actor, what, about = null) => { if (me && me !== NOBODY) db.run('INSERT INTO audit(person_id,at,who,what,about) VALUES(?,?,?,?,?)', me, now(), actor?.agent?.name ?? null, what, about ? db.seal(JSON.stringify(about)) : null); };
  const history = (me, max = 200) => db.all('SELECT at,who,what,about FROM audit WHERE person_id=? ORDER BY id DESC LIMIT ?', me, max).map((r) => ({ at: r.at, who: r.who, what: r.what, ...(r.about ? JSON.parse(db.open(r.about)) : {}) }));

  function pairView(p, me) {
    const mine = p.a === me, other = otherOf(p, me), d = defaults(p, me), own = other ? nameOf(other) : null, name = calls(p, me), r = reach(p, me);
    return {
      id: p.id, state: p.state, i_invited: mine, name, calls_themself: own && plain(own) !== plain(name) ? own : undefined,
      quick: !!p.quick, invited_as: mine ? p.invite_name : undefined, words: p.b ? checkWords(p.id) : undefined, sure: !!p[`${half(p, me)}_sure_at`],
      opened_at: p.opened_at, closed_at: p.closed_at ?? undefined, ended_by_me: p.state === 'closed' ? p.closed_by === me : undefined, invite_until: p.state === 'invited' ? p.invite_until : undefined,
      missing: p.state !== 'open' || !other ? undefined : !r.has_agent ? 'agent' : !r.by && !r.looks ? 'wake' : undefined, looks: r?.looks, has_agent: r?.has_agent, last_here: r ? r.last_here : undefined, woken_by: r ? r.by : undefined, reach: r?.text,
      free: d.free, starts: d.starts, muted: quiet(p, me), created_at: p.created_at, test: other && person(other)?.email?.startsWith('test:') ? true : undefined, made_up: other && person(other)?.email?.startsWith('try:') ? true : undefined, // the sender of a wake-up test, gone after an hour; and Jules, for practice
    };
  }
  const pairs = (me) => db.all('SELECT * FROM pairs WHERE a=? OR b=? ORDER BY created_at DESC LIMIT 200', me, me);

  /** Finds a contact by the name this person uses, or by its id. One answer, or several to choose from, or some that might be meant. Never a guess. */
  function findContact(me, wanted) {
    const said = String(wanted ?? '').trim(), open = pairs(me).filter((p) => p.state === 'open'), exact = open.find((p) => p.id === said), key = plain(said), first = (s) => plain(s).split(' ')[0];
    if (exact) return { one: exact };
    const same = open.filter((p) => plain(calls(p, me)) === key);
    if (same.length) return same.length === 1 ? { one: same[0] } : { many: same };
    const short = key.includes(' ') ? [] : open.filter((p) => first(calls(p, me)) === key); // "Jules" for "Jules Miller"
    if (short.length) return short.length === 1 ? { one: short[0] } : { many: short };
    return { near: open.filter((p) => first(calls(p, me)) === first(said) || plain(nameOf(otherOf(p, me))) === key) }; // a full name we do not know, or how somebody calls themselves now
  }
  const choice = (list, me) => ({ contacts: list.map((p) => ({ contact_id: p.id, name: calls(p, me), ...(pairView(p, me).calls_themself ? { calls_themself: nameOf(otherOf(p, me)) } : {}), connected_since: new Date(p.opened_at ?? p.created_at).toISOString() })) });
  // The contact that is meant, or null for somebody new. Anything in between is asked, never decided here.
  function meant(me, input) {
    if (input.contact) { const p = pairOf(String(input.contact), me); need(p.state === 'open', p.state === 'closed' ? 'This connection was ended. A new introduction is needed.' : 'This person has not accepted the invitation yet.', 409, 'not_connected'); return p; }
    const found = findContact(me, input.them);
    if (found.one) return found.one;
    need(!found.many, `You know more than one ${input.them}. Say which one: use the contact_id.`, 409, 'which_contact', found.many && choice(found.many, me));
    need(!found.near?.length || input.somebody_new === true, `“${input.them}” is not in the contacts under that name. Did you mean ${(found.near ?? []).map((p) => calls(p, me)).join(' or ')}? Use the contact_id, or say that it is somebody new.`, 409, 'which_contact', found.near?.length ? choice(found.near, me) : undefined);
    return null;
  }

  const inviteLink = (token) => `${config.base}/i/${token}`;
  const INVITE = 7 * DAY;
  function newPair(me, name, { quick, free = false, days = INVITE } = {}) {
    limit(`invite:${me}`, 30, DAY, 'That is enough invitations for today.');
    need(db.get("SELECT COUNT(*) AS n FROM pairs WHERE a=? AND state='invited' AND invite_until>?", me, now()).n < 20, 'You have 20 open invitations. Cancel one first.');
    const token = easySecret(), id = newId('c');
    db.run("INSERT INTO pairs(id,a,state,invite_hash,invite_box,invite_name,invite_until,quick,a_calls,a_free,a_starts,created_at) VALUES(?,?,'invited',?,?,?,?,?,?,?,?,?)", id, me, sha(token), db.seal(token), name, now() + days, quick ? 1 : 0, name, free ? 1 : 0, free ? 1 : 0, now());
    return { id, link: inviteLink(token) };
  }
  // quick: whoever opens the link is connected at once (made by an agent, sent by its owner). Otherwise the inviter confirms first that it is them.
  function invite(actor, input) {
    const me = actor.me, name = oneLine(input.name, 40, 'The name');
    return act((tell) => {
      const { id, link } = newPair(me, name, { quick: input.quick === true, free: !!actor.agent });
      trace(me, actor, 'invited', { contact: name }); tell(me, 'people');
      return { connection: pairView(pairOf(id, me), me), link, until: now() + INVITE };
    });
  }
  function renewInvite(actor, id) {
    return act(() => {
      const p = pairOf(id, actor.me);
      need(p.a === actor.me && p.state === 'invited', 'This invitation was already used.', 409);
      limit(`invite:${actor.me}`, 30, DAY, 'That is enough invitations for today.');
      const token = easySecret(), until = now() + INVITE;
      db.run('UPDATE pairs SET invite_hash=?, invite_box=?, invite_until=? WHERE id=?', sha(token), db.seal(token), until, p.id);
      db.run("UPDATE topics SET expires_at=?, state=CASE WHEN state='expired' THEN 'talking' ELSE state END, ended_at=NULL WHERE pair_id=? AND state IN ('talking','expired')", until, p.id); // what was written waits on
      return { link: inviteLink(token), until };
    });
  }
  const linkOf = (p) => (p.state === 'invited' && p.invite_box && p.invite_until > now() ? inviteLink(db.open(p.invite_box)) : null);

  function openInvite(token) {
    const p = typeof token === 'string' && token.length < 60
      ? db.get("SELECT * FROM pairs WHERE invite_hash=? AND state='invited' AND invite_until>?", sha(token), now()) : null;
    need(p, 'This invitation was already used, or it is older than seven days. Ask for a new link.', 404, 'invite_gone');
    return p;
  }
  function peekInvite(token) {
    const p = openInvite(token), ts = p.quick ? db.all("SELECT title,goal FROM topics WHERE pair_id=? AND state<>'draft' ORDER BY created_at", p.id) : [];
    return { from: nameOf(p.a), for: p.invite_name, until: p.invite_until, quick: !!p.quick, topic: ts[0] ? { title: db.open(ts[0].title), goal: db.open(ts[0].goal) } : null, more: Math.max(0, ts.length - 1) };
  }
  // A conversation that had no other side yet gets one: everything written so far goes into that inbox, in order.
  function bring(id, p, newcomer, free, post) {
    const t = db.get('SELECT * FROM topics WHERE id=?', id), waiting = db.all("SELECT id FROM messages WHERE topic_id=? AND state='sent' ORDER BY seq", id);
    db.run('INSERT INTO sides(topic_id,person_id,free) VALUES(?,?,?)', id, newcomer, free ? 1 : 0);
    db.run("UPDATE topics SET pair_id=?, state=CASE WHEN state='expired' THEN 'talking' ELSE state END, ended_at=NULL, updated_at=?, expires_at=? WHERE id=?", p.id, now(), now() + IDLE, id);
    if (t.state === 'draft') return;
    for (const w of waiting) { const m = messageRow(w.id); post(newcomer, 'message', { pair: p.id, topic: id, message: m.id, sort: isPlain(m) }); if (m.type === 'request' && m.point === 'open') sheet.fromRequest(topicOf(id, m.person_id), m); remind.watchMessage(m, newcomer); }
    if (!waiting.length) post(newcomer, 'conversation', { detail: 'new', pair: p.id, topic: id });
  }
  const isPlain = (m) => m.kind === 'message' && !m.type; // it does not say itself what it is
  const between = (x, y) => db.get("SELECT * FROM pairs WHERE state IN ('joined','open') AND ((a=? AND b=?) OR (a=? AND b=?))", x, y, y, x);
  /** Somebody takes up an invitation: the person, or their agent to whom they gave the link. That is their yes to the connection. */
  function acceptInvite(actor, token) {
    const me = actor.me, free = !!actor.agent;
    return act((tell, post) => {
      const p = openInvite(token), already = p.a === me ? null : between(p.a, me);
      need(p.a !== me, 'This is your own invitation. Send the link to the other person.', 409, 'own_invite');
      if (!p.quick) {
        if (already) { db.run('DELETE FROM pairs WHERE id=?', p.id); return pairView(already, me); }
        db.run("UPDATE pairs SET b=?, b_calls=?, b_free=?, b_starts=?, state='joined', invite_hash=NULL, invite_box=NULL WHERE id=?", me, nameOf(p.a), free ? 1 : 0, free ? 1 : 0, p.id);
        tell(p.a, 'joined', { pair: p.id, who: nameOf(me) }); tell(me, 'people');
        return pairView(pairOf(p.id, me), me);
      }
      const brought = db.all('SELECT id FROM topics WHERE pair_id=? ORDER BY created_at', p.id).map((r) => r.id);
      if (already) { // the two know each other: the conversation moves into their connection, and the link is used up
        if (already.state === 'joined') db.run("UPDATE pairs SET state='open', opened_at=? WHERE id=?", now(), already.id);
        for (const id of brought) bring(id, already, me, free || defaults(already, me).free, post);
        db.run('DELETE FROM pairs WHERE id=?', p.id);
      } else {
        db.run("UPDATE pairs SET b=?, b_calls=?, b_free=?, b_starts=?, state='open', opened_at=?, invite_hash=NULL, invite_box=NULL WHERE id=?", me, nameOf(p.a), free ? 1 : 0, free ? 1 : 0, now(), p.id);
        for (const id of brought) bring(id, p, me, free, post);
        post(p.a, 'contact', { detail: 'joined', pair: p.id });
      }
      const into = already ?? p; if (!already) { trace(me, actor, 'connected', { contact: nameOf(p.a) }); trace(p.a, { agent: { name: 'the link' } }, 'connected', { contact: calls(p, p.a) }); }
      tell(p.a, 'opened', { topic: brought[0], pair: into.id, who: calls(into, p.a) }); tell(me, 'people');
      return { ...pairView(pairOf(into.id, me), me), topic_id: brought[0], topic_ids: brought };
    });
  }
  /** A conversation that waits for a link to be opened goes to somebody this person already knows. Only they can say that it is the same person. */
  function deliver(actor, input) {
    const me = actor.me;
    return act((tell, post) => {
      const t = topicOf(input.topic_id, me), from = pairOf(t.pair_id, me), to = pairOf(String(input.contact), me), other = otherOf(to, me);
      need(t.starter === me && from.state === 'invited', 'This conversation already has its other side.', 409, 'already_delivered');
      need(to.state === 'open', 'You are not connected with this person.', 409, 'not_connected');
      bring(t.id, to, other, defaults(to, other).free, post);
      if (!db.get('SELECT 1 AS x FROM topics WHERE pair_id=?', from.id)) db.run('DELETE FROM pairs WHERE id=?', from.id); // nothing else hangs on that link
      trace(me, actor, 'matched', { contact: calls(to, me), topic: t.id });
      tell(other, 'topic', { topic: t.id, who: calls(to, other) }); tell(me, 'people'); tell(me, 'sent', { topic: t.id });
      return topicView(topicOf(t.id, me), me);
    });
  }
  function confirmJoin(actor, id, yes) {
    humanOnly(actor);
    return act((tell, post) => {
      const p = pairOf(id, actor.me);
      need(p.a === actor.me && p.state === 'joined', 'Nothing to confirm here.', 409);
      if (yes === true) {
        db.run("UPDATE pairs SET state='open', opened_at=?, a_sure_at=? WHERE id=?", now(), now(), p.id);
        post(p.a, 'contact', { detail: 'joined', pair: p.id }); post(p.b, 'contact', { detail: 'joined', pair: p.id });
        for (const who of [p.a, p.b]) trace(who, who === p.a ? actor : { agent: { name: 'the other person' } }, 'connected', { contact: calls(p, who) });
        tell(p.b, 'confirmed', { pair: p.id, who: calls(p, p.b) }); tell(p.a, 'people');
        return pairView(pairOf(id, actor.me), actor.me);
      }
      db.run('DELETE FROM pairs WHERE id=?', p.id);
      tell(p.b, 'people'); tell(p.a, 'people');
      return { removed: true };
    });
  }
  /** The person has compared the two words with the other one, by phone or face to face. Until then a contact is only "whoever had the link". */
  function sure(actor, id, yes) {
    humanOnly(actor);
    return act((tell) => { const p = pairOf(id, actor.me); need(p.b, 'Nobody has opened this link yet.', 409); db.run(`UPDATE pairs SET ${half(p, actor.me)}_sure_at=? WHERE id=?`, yes === false ? null : now(), p.id); trace(actor.me, actor, yes === false ? 'not_sure' : 'sure', { contact: calls(p, actor.me) }); tell(actor.me, 'people'); return pairView(pairOf(id, actor.me), actor.me); });
  }
  function pairSettings(actor, id, input) {
    humanOnly(actor);
    return act((tell) => {
      const p = pairOf(id, actor.me), side = half(p, actor.me), d = defaults(p, actor.me), name = optional(input.call, 40, 'The name');
      const free = typeof input.free === 'boolean' ? input.free : d.free, starts = typeof input.starts === 'boolean' ? input.starts : d.starts;
      db.run(`UPDATE pairs SET ${side}_free=?, ${side}_starts=?, ${side}_calls=? WHERE id=?`, free ? 1 : 0, starts ? 1 : 0, name ? name.replace(/\s+/g, ' ') : calls(p, actor.me), p.id);
      if (free !== d.free || starts !== d.starts) trace(actor.me, actor, 'allowed', { contact: calls(p, actor.me), free, starts });
      tell(actor.me, 'people');
      return pairView(pairOf(id, actor.me), actor.me);
    });
  }
  /** Quiet: what this contact writes still lands in the inbox, but no agent is told about it. An agent may set this when its person asks; it takes nothing away. */
  function mute(actor, id, on) {
    return act((tell) => {
      const p = pairOf(id, actor.me); need(p.state === 'open', 'You are not connected with this person.', 409, 'not_connected');
      if (quiet(p, actor.me) !== on) { db.run(`UPDATE pairs SET ${half(p, actor.me)}_muted=? WHERE id=?`, on ? 1 : 0, p.id); trace(actor.me, actor, on ? 'muted' : 'unmuted', { contact: calls(p, actor.me) }); tell(actor.me, 'people'); }
      return pairView(pairOf(id, actor.me), actor.me);
    });
  }
  /**
   * Ends a connection. From this moment nobody can write, start anything or be notified through it. What the other side has not fetched yet is taken
   * back. Conversations stay readable for both until they are deleted after the usual time. Whoever ended it can take that back.
   */
  function endPair(actor, id) {
    return act((tell, post) => {
      const me = actor.me, p = pairOf(id, me), other = otherOf(p, me);
      if (p.state !== 'open') { need(p.state !== 'closed', 'This connection has already ended.', 409); db.run('DELETE FROM pairs WHERE id=?', p.id); tell(other, 'people'); tell(me, 'people'); return { removed: true }; }
      db.run("UPDATE pairs SET state='closed', closed_at=?, closed_by=? WHERE id=?", now(), me, p.id);
      const unread = (to, from) => db.all('SELECT e.id, e.message_id, e.topic_id FROM events e JOIN messages m ON m.id=e.message_id WHERE e.pair_id=? AND e.person_id=? AND m.person_id=? AND e.got_at IS NULL AND e.ack_at IS NULL AND e.seen_at IS NULL', p.id, to, from);
      const mine = unread(other, me), theirs = unread(me, other);
      for (const [list, why] of [[mine, 'back'], [theirs, 'ended']]) for (const u of list) { db.run("UPDATE messages SET state='gone', why=? WHERE id=?", why, u.message_id); db.run('DELETE FROM events WHERE id=?', u.id); }
      db.run("DELETE FROM messages WHERE state='held' AND topic_id IN (SELECT id FROM topics WHERE pair_id=?)", p.id);
      db.run("DELETE FROM topics WHERE state='draft' AND pair_id=?", p.id);
      db.run("UPDATE topics SET state='stopped', ended_at=?, updated_at=? WHERE pair_id=? AND state IN ('talking','people','suggested')", now(), now(), p.id);
      post(other, 'contact', { detail: 'ended', pair: p.id });
      for (const topic of new Set(theirs.map((u) => u.topic_id))) post(other, 'conversation', { detail: 'undelivered', pair: p.id, topic });
      trace(me, actor, 'ended', { contact: calls(p, me) }); trace(other, { agent: { name: 'the other side' } }, 'ended', { contact: calls(p, other) });
      tell(other, 'people'); tell(me, 'people');
      return { ...pairView(pairOf(id, me), me), taken_back: mine.length };
    });
  }
  function reopenPair(actor, id) {
    humanOnly(actor);
    return act((tell, post) => {
      const me = actor.me, p = pairOf(id, me), other = otherOf(p, me);
      need(p.state === 'closed' && p.closed_by === me, 'Only the person who ended this connection can open it again.', 409);
      need(!between(me, other), 'You are connected with this person already.', 409);
      db.run("UPDATE pairs SET state='open', closed_at=NULL, closed_by=NULL WHERE id=?", p.id);
      trace(me, actor, 'reopened', { contact: calls(p, me) }); post(other, 'contact', { detail: 'joined', pair: p.id }); tell(other, 'people'); tell(me, 'people');
      return pairView(pairOf(id, me), me);
    });
  }
  function removePair(actor, id) { // with every conversation, for both, at once
    humanOnly(actor);
    return act((tell) => {
      const p = pairOf(id, actor.me);
      db.run('DELETE FROM pairs WHERE id=?', p.id); trace(actor.me, actor, 'deleted_contact', { contact: calls(p, actor.me) });
      tell(otherOf(p, actor.me), 'people'); tell(actor.me, 'people');
      return { removed: true };
    });
  }

  // ---- Say it once: what counts in every topic -------------------------------------------------------------
  const aboutOf = (me, state = 'saved') => db.all('SELECT * FROM about WHERE person_id=? AND state=? ORDER BY kind, id', me, state)
    .map((r) => ({ id: r.id, kind: r.kind, text: db.open(r.body), ...(r.agent_name ? { agent: r.agent_name } : {}) }));
  const sameText = (x, y) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === y.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // A person saves. An agent only suggests, one or several lines at a time.
  function aboutAdd(actor, input) {
    const kind = input.secret === true ? 'secret' : 'note', state = actor.agent ? 'suggested' : 'saved', max = actor.agent ? 60 : 80;
    const lines = (Array.isArray(input.items) ? input.items : String(input.text ?? '').split('\n')).map((x) => String(x).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')).filter((x) => clean(x)).slice(0, 40).map((x) => oneLine(x, 300, 'One point'));
    need(lines.length, 'Write at least one point.');
    return act((tell) => {
      limit(`about:${actor.me}`, 400, DAY, 'That was a lot for one day.');
      const have = [...aboutOf(actor.me), ...aboutOf(actor.me, 'suggested')]; let added = 0;
      for (const line of lines) {
        const twin = have.find((h) => sameText(h.text, line));
        if (twin && (actor.agent || aboutOf(actor.me).some((h) => h.id === twin.id))) continue;
        if (twin) db.run('DELETE FROM about WHERE id=?', twin.id);
        need(db.get('SELECT COUNT(*) AS n FROM about WHERE person_id=? AND state=?', actor.me, state).n < max, actor.agent ? 'There are 60 suggestions already. Your owner has to look at them first.' : 'That is 80 points. Take one away first.', 409);
        db.run('INSERT INTO about(person_id,kind,state,body,agent_name,created_at) VALUES(?,?,?,?,?,?)', actor.me, kind, state, db.seal(line), actor.agent?.name ?? null, now());
        have.push({ id: 0, text: line }); added += 1;
      }
      if (added) tell(actor.me, actor.agent ? 'suggestions' : 'about');
      return { added, waiting: db.get("SELECT COUNT(*) AS n FROM about WHERE person_id=? AND state='suggested'", actor.me).n };
    });
  }
  function aboutKeep(actor, input) { // confirms a suggestion, or moves a point between "may mention" and "secret"
    humanOnly(actor);
    return act((tell) => {
      const r = Number.isSafeInteger(input.id) ? db.get('SELECT * FROM about WHERE id=? AND person_id=?', input.id, actor.me) : null;
      need(r, 'This point is gone.', 404);
      db.run("UPDATE about SET state='saved', kind=?, body=? WHERE id=?", typeof input.secret === 'boolean' ? (input.secret ? 'secret' : 'note') : r.kind, db.seal(optional(input.text, 300, 'The point') ?? db.open(r.body)), r.id);
      tell(actor.me, 'about');
      return { saved: true };
    });
  }
  function aboutRemove(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      if (input.all_suggestions === true) db.run("DELETE FROM about WHERE person_id=? AND state='suggested'", actor.me);
      else db.run('DELETE FROM about WHERE id=? AND person_id=?', Number(input.id) || 0, actor.me);
      tell(actor.me, 'about');
      return { removed: true };
    });
  }
  function cardMake(actor, input) {
    humanOnly(actor);
    const token = easySecret(), name = optional(input.name, 40, 'The name') ?? 'Agent';
    limit(`card:${actor.me}`, 30, DAY);
    db.run('DELETE FROM cards WHERE person_id=? OR expires_at<?', actor.me, now());
    db.run('INSERT INTO cards(hash,person_id,name,expires_at) VALUES(?,?,?,?)', sha(token), actor.me, name, now() + DAY);
    return { link: `${config.base}/k/${token}` };
  }
  function card(token) {
    const c = typeof token === 'string' && token.length < 60 ? db.get('SELECT * FROM cards WHERE hash=? AND expires_at>?', sha(token), now()) : null;
    need(c, 'This private page is gone. Its owner can make a new link in Pearline.', 404, 'card_gone');
    // The page shows what may be mentioned, so an agent does not repeat it. Secrets stay out: the link could get lost.
    return { me: nameOf(c.person_id), known: aboutOf(c.person_id).filter((x) => x.kind === 'note').map((x) => x.text), actor: { me: c.person_id, agent: { id: null, name: c.name } } };
  }

  // ---- Conversations ---------------------------------------------------------------------------------------

  function topicOf(id, me) {
    need(typeof id === 'string' && id.length < 40, 'Unknown conversation.', 404, 'not_found');
    const t = db.get('SELECT t.* FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE t.id=? AND (p.a=? OR p.b=?)', id, me, me);
    need(t && (t.state !== 'draft' || t.starter === me), 'Unknown conversation.', 404, 'not_found');
    if (t.state === 'draft' && t.expires_at <= now()) { db.run('DELETE FROM topics WHERE id=?', t.id); throw new Fail('Unknown conversation.', 404, 'not_found'); }
    if (['talking', 'people', 'suggested'].includes(t.state) && t.expires_at <= now()) {
      t.state = 'expired'; t.ended_at = t.expires_at; // the clock writes it down and tells both sides, see sweep()
    }
    t.pair = db.get('SELECT * FROM pairs WHERE id=?', t.pair_id);
    t.other = otherOf(t.pair, me) ?? NOBODY; t.otherName = calls(t.pair, me);
    return t;
  }
  const agentHere = (t, who) => who !== NOBODY && (agentsOf(who).length > 0 || desksOf(who).length > 0 || !!db.get('SELECT 1 AS x FROM seats WHERE topic_id=? AND person_id=? AND seen_at IS NOT NULL', t.id, who));
  const sideOf = (t, who) => db.get('SELECT * FROM sides WHERE topic_id=? AND person_id=?', t.id, who);
  const bump = (t) => { t.tick += 1; db.run('UPDATE topics SET tick=? WHERE id=?', t.tick, t.id); return t.tick; };
  const touch = (t) => db.run('UPDATE topics SET updated_at=?, expires_at=MAX(expires_at,?), ended_at=CASE WHEN ended_at IS NULL THEN NULL ELSE ? END WHERE id=?', now(), t.other === NOBODY ? 0 : now() + IDLE, now(), t.id);
  // A mark that changes whenever something changes that this person can see, and only then.
  const markFor = (t, me) => {
    const sentTick = db.get("SELECT MAX(tick) AS k FROM messages WHERE topic_id=? AND (state='sent' OR person_id=?)", t.id, me).k ?? 0, noteTick = db.get('SELECT MAX(tick) AS k FROM notes WHERE topic_id=? AND person_id=?', t.id, me).k ?? 0;
    return db.mark(`${t.id}:${me}:${sentTick}:${noteTick}:${t.state}:${t.offer}:${t.suggestion}:${t.pair.state}:${sideOf(t, me)?.prepared ?? ''}`);
  };
  const sentOf = (t, max = 200) => db.all("SELECT * FROM (SELECT * FROM messages WHERE topic_id=? AND state='sent' ORDER BY seq DESC LIMIT ?) ORDER BY seq", t.id, max);
  const shownTo = (t, me) => db.all("SELECT * FROM (SELECT * FROM messages WHERE topic_id=? AND seq IS NOT NULL AND (state='sent' OR (state='gone' AND person_id=?)) ORDER BY seq DESC LIMIT 200) ORDER BY seq", t.id, me);
  const lastSent = (t) => db.get("SELECT * FROM messages WHERE topic_id=? AND state='sent' ORDER BY seq DESC LIMIT 1", t.id);
  const draftsOf = (t, me) => db.all("SELECT * FROM messages WHERE topic_id=? AND person_id=? AND state='held' ORDER BY tick", t.id, me);
  const lane = (t, me) => db.all('SELECT * FROM notes WHERE topic_id=? AND person_id=? ORDER BY tick', t.id, me);
  const setState = (t, state) => { t.state = state; const over = ['decided', 'declined', 'resolved', 'stopped'].includes(state); db.run('UPDATE topics SET state=?, ended_at=?, updated_at=? WHERE id=?', state, over ? now() : null, now(), t.id); };
  const setDeal = (t, offer, suggestion) => { t.offer = offer; t.suggestion = suggestion; db.run('UPDATE topics SET offer=?, suggestion=? WHERE id=?', offer, suggestion, t.id); db.run('UPDATE sides SET vote=NULL, voted_at=NULL, prepared=NULL WHERE topic_id=?', t.id); };
  const noteText = (n) => (n.kind === 'rejected' ? JSON.parse(db.open(n.body)).why || '' : db.open(n.body));
  const messageRow = (id) => db.get('SELECT * FROM messages WHERE id=?', id);
  const byMid = (t, mid, what = 'Unknown message.') => { const m = typeof mid === 'string' ? db.get("SELECT * FROM messages WHERE mid=? AND topic_id=? AND state='sent'", mid, t.id) : null; need(m, what, 404, 'not_found'); return m; };

  // `agentId` is set for an agent that can read all conversations of its owner, so all their secrets count.
  function secretsOf(t, me, agentId) {
    const list = [...aboutOf(me).filter((x) => x.kind === 'secret').map((x) => x.text), ...(t ? lane(t, me).filter((n) => n.kind === 'secret').map(noteText) : [])];
    if (agentId) for (const r of db.all("SELECT body FROM notes WHERE person_id=? AND kind='secret' AND topic_id<>? ORDER BY id DESC LIMIT 200", me, t?.id ?? '')) list.push(db.open(r.body));
    let room = 60_000; return list.filter((s) => (room -= s.length) > 0);
  }
  function findHits(t, me, body, agentId) {
    // Only what this side has said itself counts as known. Otherwise the other side could list numbers until one fits.
    // The two names are no secret between the two, even when a secret is about the other person.
    const openTexts = [nameOf(me), t.other === NOBODY ? '' : nameOf(t.other), t.otherName, ...(t.starter === me ? [db.open(t.title), db.open(t.goal)] : []), ...sentOf(t).filter((m) => m.person_id === me).map((m) => db.open(m.body))];
    return [...privateHits(body, secretsOf(t, me, agentId), openTexts), ...echoes(body, db.all('SELECT body FROM let_out WHERE person_id=?', me).map((r) => db.open(r.body)))];
  }
  const noKeys = (text, me) => { const k = keysIn(text); if (me && [...text.toLowerCase().matchAll(/\b[a-z2-9]{5}-[a-z2-9]{5}\b/g)].some((m) => [slotNow(), slotNow() - 1].some((s) => codeIn(me, s) === m[0]))) k.push('a sign-in code'); need(!k.length, `Not sent: it contains ${k.join(' and ')}. Pearline does not carry passwords, keys, card or ID numbers, or addresses that open somebody’s page. Leave it out, or let the two people tell each other.`, 409, 'not_for_messages'); };

  /** Words that would hurt are stopped once, whoever writes them: an agent finds a better way, a person is asked whether they mean it. */
  const gentle = (actor, input, ...texts) => { if (input.tone_checked === true) return; const h = heated(texts.filter((x) => typeof x === 'string').join('\n')); need(!h.length, actor.agent ? `Not sent: this would hurt when it arrives (${h.join(', ')}). Say what your person needs and how much it matters to them, true but kind, and leave out the anger. Do not say that you have softened it, and do not make up a nicer story. If the words are meant as they stand (“Nora hates mushrooms”), send it again with tone_checked: true.` : `This would arrive exactly as you wrote it: ${h.join(', ')}. Your agent could say it in a kinder way.`, 409, 'tone', { words: h }); };

  // ---- Plans ------------------------------------------------------------------------------------------------
  // What belongs together has one name: “Trip for Dad”. It is the heading on the sheet, and conversations can be filed under it, too. Both sides see it.
  const plan1 = (pair, v) => { const s = optional(v, 60, 'The name of the plan'); if (!s) return null; const name = s.replace(/\s+/g, ' '), there = db.all('SELECT plan FROM topics WHERE pair_id=? AND plan IS NOT NULL ORDER BY updated_at DESC LIMIT 200', pair).map((r) => db.open(r.plan)).find((x) => plain(x) === plain(name)); return there ?? sheet.known(pair, name); };
  function file(actor, input) {
    return act((tell) => {
      const p = pairOf(input.connection_id, actor.me), name = plan1(p.id, input.plan), ids = input.topics ?? []; need(ids.length + (input.entries?.length ?? 0) > 0, 'Say which conversations or entries belong to it.');
      for (const id of ids) { const t = topicOf(id, actor.me); need(t.pair_id === p.id, 'This conversation is with somebody else.', 409); need(!sheet.isSheet(t), 'The Collaboration Sheet itself belongs to no plan.', 409); db.run('UPDATE topics SET plan=? WHERE id=?', name ? db.seal(name) : null, t.id); }
      if (input.entries?.length) sheet.file(p, input.entries, name); for (const who of [actor.me, otherOf(p, actor.me)]) tell(who, 'people'); return plans(p, actor.me);
    });
  }
  /** Everything that has one name, for one connection: how much of it is done, what comes next, and the conversations about it. */
  function plans(p, me) {
    const out = new Map(), at = (name) => { const k = plain(name); if (!out.has(k)) out.set(k, { plan: name, to_do: 0, done: 0, to_settle: 0, settled: 0, notes: 0, topics: [], money: [], next: null }); return out.get(k); };
    const v = sheet.view(p, me, true); for (const e of v.todo) if (e.heading) { const x = at(e.heading); x.to_do += 1; if (e.due_at && (!x.next || e.due_at < x.next.due_at)) x.next = { text: e.text, due: e.due, due_at: e.due_at, who: e.who }; } for (const e of v.past) if (e.heading && e.kind === 'todo' && e.state === 'done') at(e.heading).done += 1; for (const e of v.settle) if (e.heading) at(e.heading).to_settle += 1; for (const e of v.agreements) if (e.heading) { const x = at(e.heading); x.settled += 1; x.money.push(...(e.money ?? []).filter((m) => m.counted)); } for (const e of v.notes) if (e.heading) { const x = at(e.heading); x.notes += 1; if (e.due_at > now() && (!x.next || e.due_at < x.next.due_at)) x.next = { text: e.text, due: e.due, due_at: e.due_at, note: true }; }
    for (const r of db.all("SELECT id, title, plan, state, updated_at FROM topics WHERE pair_id=? AND plan IS NOT NULL AND (state<>'draft' OR starter=?) ORDER BY updated_at DESC", p.id, me)) at(db.open(r.plan)).topics.push({ id: r.id, title: db.open(r.title), state: r.state });
    return [...out.values()].filter((x) => x.to_do + x.done + x.to_settle + x.settled + x.notes + x.topics.length > 1) /* one thing alone is no plan */.sort((x, y) => (x.next?.due_at ?? Infinity) - (y.next?.due_at ?? Infinity));
  }
  // ---- Writing ---------------------------------------------------------------------------------------------

  // Details that may come with a message. All of them are optional: people just talk, their agents may sort it.
  const DETAILS = [['due', 120, 'The date'], ['who', 120, 'Who does it'], ['happened', 1500, 'What happened'], ['context', 1500, 'The background'], ['words', 1500, 'The own words']];
  const detailsOf = (x) => { const out = {}; for (const [k, max, what] of DETAILS) { const v = optional(x?.[k], max, what); if (v) out[k] = v; } return Object.keys(out).length ? out : null; };
  // Several things in one text, one after the other: "REQUEST: ...", "QUESTION: ...", with lines such as "By: Friday". Each becomes a message of its own.
  const TAG = /^\s*(?:[-*•]\s*|\d+[.)]\s*)?\[?(FYI|QUESTION|REQUEST|TASK|DECISION|DONE)\]?\s*[:：]\s*(.*)$/i, LINE = /^\s*(by|due|who|urgent|what happened|background|own words)\s*[:：]\s*(.*)$/i;
  const FIELD = { by: 'due', due: 'due', who: 'who', 'what happened': 'happened', background: 'context', 'own words': 'words' };
  function split(body) {
    if (!body.split('\n').some((l) => TAG.test(l))) return [{ text: body }];
    const out = []; let at = null;
    for (const line of body.split('\n')) {
      const tag = TAG.exec(line), field = at?.type && LINE.exec(line);
      if (tag) { at = { type: tag[1].toLowerCase() === 'task' ? 'request' : tag[1].toLowerCase(), lines: [tag[2]] }; out.push(at); } else if (field) { const k = field[1].toLowerCase(); if (k === 'urgent') at.urgent = !/^(no|nein|ไม่)/i.test(field[2]); else at[FIELD[k]] = field[2]; } else if (!line.trim() && at?.type) at = null;
      else { if (!at) { if (!line.trim()) continue; at = { lines: [] }; out.push(at); } at.lines.push(line); }
    }
    return out.map(({ lines, ...x }) => ({ ...x, text: lines.join('\n').trim() })).filter((x) => x.text).slice(0, 20);
  }

  // The same thing twice is one thing: a key that was used before, or the very same words again right after each other within ten minutes.
  function twin(t, me, x) {
    if (x.key) {
      const m = db.get('SELECT * FROM messages WHERE topic_id=? AND person_id=? AND idem=?', t.id, me, sha(x.key));
      if (m) { need(m.edited || (db.open(m.body) === x.body && m.kind === x.kind), 'This idempotency key was already used for a different message. Use a new key for a new message.', 409, 'key_used'); return m; }
    }
    const m = db.get("SELECT * FROM messages WHERE topic_id=? AND state<>'gone' AND (state='sent' OR person_id=?) ORDER BY tick DESC LIMIT 1", t.id, me);
    return m && m.person_id === me && m.kind === x.kind && (m.about ?? null) === (x.about ?? null) && (m.how ?? null) === (x.how ?? null) && now() - m.created_at < 10 * MIN && db.open(m.body) === x.body ? m : null;
  }
  // An agent that has written a lot without its owner looks like two machines talking to each other. Then the owner says "go on". Nothing is lost.
  const paced = (t, me) => db.get("SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND person_id=? AND agent_name IS NOT NULL AND state='sent' AND sent_at>?", t.id, me, Math.max(now() - DAY, sideOf(t, me).fresh_from ?? 0)).n >= PACE;

  /** Writes one message of one side: it is sent, or held until the owner has looked at it. Everything that is said goes through here. */
  function write(t, actor, x) {
    return act((tell) => {
      const me = actor.me, all = [x.body, ...Object.values(x.more ?? {})].join('\n'); noKeys(all, me);
      const again = twin(t, me, x); if (again) return { m: again, again: true, held: again.state === 'held', hits: [] };
      limit(`message:${me}`, 400, DAY, 'That is enough messages for today.');
      const hits = actor.agent ? findHits(t, me, all, actor.agent.id) : [], why = !actor.agent ? null : hits.length ? 'secret' : t.state === 'draft' || !sideOf(t, me).free ? 'ask' : paced(t, me) ? 'pace' : null;
      // A better version takes the place of the one that was held because of a secret, and of a draft it is meant to replace. Other drafts wait in line.
      db.run(`DELETE FROM messages WHERE topic_id=? AND person_id=? AND state='held'${x.replaces ? '' : " AND why='secret'"}`, t.id, me);
      need(!why || draftsOf(t, me).length < 20, 'Twenty messages wait for your owner already. They have to look at them first.', 409, 'too_many_drafts');
      const id = db.run('INSERT INTO messages(mid,topic_id,person_id,agent_id,agent_name,kind,type,urgent,body,more,about,how,state,why,hits,idem,tick,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        newId('m'), t.id, me, actor.agent?.id ?? null, actor.agent?.name ?? null, x.kind, x.type ?? null, x.urgent ? 1 : 0, db.seal(x.body), x.more ? db.seal(JSON.stringify(x.more)) : null, x.about ?? null, x.how ?? null,
        'held', why ?? 'ask', hits.length ? db.seal(JSON.stringify(hits)) : null, x.key ? sha(x.key) : null, bump(t), now()).lastInsertRowid;
      if (why) tell(me, 'held', { topic: t.id }); else release(t, id);
      return { m: messageRow(id), held: !!why, why, hits };
    });
  }

  /** A message leaves. It gets its place in the conversation, lands in the inbox of the other side, and says what it changes. */
  function release(t, id) {
    act((tell, post) => {
      const m = messageRow(id), me = m.person_id, peer = t.other, about = m.about ? messageRow(m.about) : null, x = moreOf(m), only = !!x.ops && !x.said; t.seq += 1; // only: a change of the sheet without a word to go with it
      db.run("UPDATE messages SET state='sent', why=NULL, hits=NULL, seq=?, sent_at=?, tick=? WHERE id=?", t.seq, now(), bump(t), id);
      db.run('UPDATE topics SET seq=? WHERE id=?', t.seq, t.id); touch(t);
      // Whatever this side had received before is answered with this. What came in the meantime stays new.
      const holding = m.kind === 'message' && (!m.type || m.type === 'fyi') && !x.ops && !!m.agent_name && !m.urgent && isHolding(db.open(m.body)); // “I am asking her” is no answer
      if (m.kind !== 'mark' && !only && !holding) inbox.done(me, 'answer', m.agent_name ?? 'in person', { topic: t.id });
      if (x.ops) sheet.apply(t, m, x.ops);
      if (m.kind === 'proposal') { setDeal(t, id, null); setState(t, 'talking'); }
      else if (m.kind === 'accept') { setDeal(t, null, m.about); setState(t, 'suggested'); }
      else if (m.kind === 'handoff') setState(t, 'people');
      else if (m.kind === 'resolved') { db.run("UPDATE messages SET point='done' WHERE topic_id=? AND point='open'", t.id); setState(t, 'resolved'); }
      else if (m.kind === 'mark') { db.run('UPDATE messages SET point=? WHERE id=?', m.how, m.about); sheet.follow(about.mid, m.how, me, m.agent_name); inbox.done(me, 'answer', m.agent_name ?? 'in person', { messages: [m.about] }); }
      if (m.how === 'corrects') db.run('UPDATE messages SET fixed_by=?, point=NULL WHERE id=?', id, m.about);
      if (m.kind === 'message' && !only) {
        if (['request', 'question', 'decision'].includes(m.type)) db.run("UPDATE messages SET point='open' WHERE id=?", id);
        // Writing something is no answer to everything that was asked. A question is settled by the message that names it, or when somebody says so.
        if (about && m.how === 're' && about.type === 'question' && about.person_id !== me && !holding) db.run("UPDATE messages SET point='done' WHERE id=? AND point='open'", about.id);
        if (['people', 'resolved', 'declined'].includes(t.state)) setState(t, 'talking');
      }
      if (about && m.how === 'corrects' && t.offer === about.id) setDeal(t, null, null); // a proposal that is corrected is off the table
      if (m.type === 'request' && peer !== NOBODY && t.pair.state === 'open') sheet.fromRequest(t, m, m.how === 'corrects' ? about : null);
      // A mere thank-you wakes nobody, unless it could be the answer to something the other side has asked here. Neither does “I am asking her, and will let you know”.
      const nod = holding || m.kind === 'message' && (!m.type || m.type === 'fyi') && !x.ops && !!m.agent_name && !m.about && !m.urgent && isNod(db.open(m.body), [nameOf(me), peer === NOBODY ? '' : nameOf(peer)]) && !db.get("SELECT 1 AS x FROM messages WHERE topic_id=? AND person_id=? AND state='sent' AND ((point='open' AND fixed_by IS NULL) OR kind='proposal')", t.id, peer) && !db.get("SELECT 1 AS x FROM sheet WHERE topic_id=? AND state='open' AND who=? AND asked_by=?", t.id, me, peer);
      post(peer, 'message', { detail: x.quiet || nod ? 'quiet' : null, pair: t.pair_id, topic: t.id, message: id, sort: isPlain(m) && !nod }); if (!x.quiet && !nod && peer !== NOBODY) remind.later(peer);
      if (m.kind === 'message') remind.watchMessage(m, peer);
      const what = { suggested: 'suggested', people: 'people', resolved: 'resolved' }[t.state] ?? 'reply';
      tell(peer, x.quiet || nod ? 'note' : m.kind === 'message' || m.kind === 'mark' ? 'reply' : what, { topic: t.id, who: peer === NOBODY ? '' : calls(t.pair, peer), type: m.type, urgent: !!m.urgent });
      tell(me, what === 'reply' ? 'sent' : what, { topic: t.id, who: t.otherName });
    });
  }

  // What belongs to us in the details of a message, and is not for showing.
  const moreOf = (m) => { const x = m.more ? JSON.parse(db.open(m.more)) : {}, { sheet: ops, quiet: q, said, deal, ...rest } = x; return { ops, quiet: !!q, said: !!said, deal, rest: Object.keys(rest).length ? rest : undefined }; };
  const remind = makeRemind({ db, now, act, inbox, need, calls, quiet, otherOf, turn: (...x) => sheet.turnOf(...x), watch: (...x) => sheet.watch(...x), waitIn: (...x) => waitIn(...x) });
  const sheet = makeSheet({ remind, gentle, db, now, act, need, text, optional, oneLine, pairOf, otherOf, calls, nameOf, defaults, topicOf, canWrite: (t) => canWrite(t), write, humanOnly, trace });

  const canWrite = (t) => {
    need(t.pair.state !== 'closed', 'This connection was ended. Nothing can be written here anymore.', 409, 'not_connected');
    need(t.pair.state !== 'joined', 'The connection still has to be confirmed.', 409, 'not_connected');
    need(!SHUT[t.state], SHUT[t.state], 409, 'closed');
  };

  function start(actor, input) {
    const me = actor.me, goal = text(input.goal, 1000, 'What it is about'), title = input.title === undefined || input.title === null ? shortTitle(goal) : oneLine(input.title, 80, 'The title');
    const first = optional(input.first_message, 4000, 'The message'), wishes = optional(input.wishes, 2000, 'The wishes'), hidden = optional(input.secret, 2000, 'The secret'), key = optional(input.key, 200, 'The key');
    noKeys(`${title}\n${goal}`, me); gentle(actor, input, title, goal, first, input.happened, input.context, input.words);
    return act((tell, post) => {
      const pid = input.connection_id ?? null, same = key && db.get('SELECT id FROM topics WHERE starter=? AND idem=?', me, sha(key));
      // A start that was sent twice is one conversation.
      const twinTopic = same ?? db.all("SELECT t.id, t.goal FROM topics t WHERE t.starter=? AND t.created_at>? AND (t.pair_id=? OR (? IS NULL AND EXISTS (SELECT 1 FROM pairs p WHERE p.id=t.pair_id AND p.invite_name=?)))", me, now() - 10 * MIN, pid, pid, input.new_person ? oneLine(input.new_person, 40, 'The other person’s name') : '').find((r) => db.open(r.goal) === goal);
      if (twinTopic) {
        // The same start again is one conversation. But the same topic with something new to say is no repetition: it goes into that conversation, and nothing is lost.
        const t = topicOf(twinTopic.id, me), link1 = linkOf(t.pair) ? { link: linkOf(t.pair) } : {}, there = db.all("SELECT body, type FROM messages WHERE topic_id=? AND person_id=? AND state<>'gone'", t.id, me).map((m) => `${m.type ?? ''}:${db.open(m.body)}`), fresh = first ? messagesFrom({ ...input, kind: 'message', text: first, key: undefined }, !!actor.agent).filter((x) => !there.includes(`${x.type ?? ''}:${x.body}`)) : [];
        need(!same || !fresh.length, 'This idempotency key was already used for a different message. Use a new key for a new message.', 409, 'key_used'); if (!fresh.length) return { ...topicView(t, me), again: true, ...link1 };
        canWrite(t); for (const [kind, body] of [['note', wishes], ['secret', hidden]]) if (body && !lane(t, me).some((n) => db.open(n.body) === body)) db.run('INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,?,?,?,?,?)', t.id, me, actor.agent?.name ?? null, kind, db.seal(body), bump(t), now());
        const done = fresh.map((x, i) => write(t, actor, { ...x, key: key ? `${key}:first:${i}` : undefined })); return { ...topicView(topicOf(t.id, me), me), added: done.map((d) => d.m.mid), ...link1 };
      }
      let link = null, p;
      if (input.new_person !== undefined) { const made = newPair(me, oneLine(input.new_person, 40, 'The other person’s name'), { quick: true, free: !!actor.agent }); link = made.link; p = pairOf(made.id, me); } else p = pairOf(pid, me);
      const waiting = p.state === 'invited' && p.a === me && p.quick === 1 && p.invite_until > now();
      need(p.state === 'open' || waiting, { joined: 'The connection still has to be confirmed.', closed: 'This connection was ended. A new introduction is needed.' }[p.state] ?? 'This person has not accepted the invitation yet.', 409, 'not_connected');
      limit(`topic:${me}`, 60, DAY, 'That is enough new conversations for today.');
      need(db.get("SELECT COUNT(*) AS n FROM topics WHERE pair_id=? AND state IN ('talking','people','suggested','draft') AND expires_at>?", p.id, now()).n < 50, 'There are 50 open conversations with this person. Finish some first.', 409);
      const mine = defaults(p, me), other = otherOf(p, me), id = newId('t'), at = now(), free = !actor.agent && typeof input.free === 'boolean' ? input.free : mine.free;
      const slips = actor.agent ? privateHits(`${title}\n${goal}`, secretsOf(null, me, actor.agent.id ?? 'all').concat(hidden ?? []), [nameOf(me), calls(p, me), other ? nameOf(other) : '']) : [];
      need(!slips.length || !mine.starts, `The other side reads what it is about, and that line repeats something secret: ${slips.join(', ')}. Please write it without that.`, 409, 'slip');
      const draft = !!actor.agent && !mine.starts;
      const plan = plan1(p.id, input.plan); db.run('INSERT INTO topics(id,pair_id,starter,title,goal,state,idem,created_at,updated_at,expires_at,plan) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, p.id, me, db.seal(title), db.seal(goal), draft ? 'draft' : 'talking', key ? sha(key) : null, at, at, other ? at + IDLE : p.invite_until, plan ? db.seal(plan) : null);
      db.run('INSERT INTO sides(topic_id,person_id,free) VALUES(?,?,?)', id, me, free ? 1 : 0);
      if (other) db.run('INSERT INTO sides(topic_id,person_id,free) VALUES(?,?,?)', id, other, defaults(p, other).free ? 1 : 0);
      const t = topicOf(id, me);
      for (const [kind, body] of [['note', wishes], ['secret', hidden]]) if (body) db.run('INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,?,?,?,?,?)', id, me, actor.agent?.name ?? null, kind, db.seal(body), bump(t), at);
      if (first) for (const [i, x] of messagesFrom({ ...input, kind: 'message', text: first, key: key ? `${key}:first` : undefined }, !!actor.agent).entries()) write(t, actor, { ...x, key: x.key && `${x.key}:${i}` });
      if (draft) tell(me, 'held', { topic: id });
      else { tell(me, 'topic', { topic: id }); if (!first && !actor.agent) post(me, 'owner', { detail: 'open', pair: p.id, topic: id }); if (!lastSent(t)) { post(other, 'conversation', { detail: 'new', pair: p.id, topic: id }); tell(other, 'topic', { topic: id, who: other ? calls(p, other) : '' }); } }
      return { ...topicView(topicOf(id, me), me), ...(linkOf(p) ? { link: link ?? linkOf(p) } : {}) };
    });
  }
  // One text, one or several messages.
  function messagesFrom(input, agent = false) {
    const kind = input.kind ?? 'message', body = text(input.text, 4000, 'The message'), key = optional(input.key, 200, 'The key') ?? undefined;
    need(!input.type || TYPES.includes(input.type), 'Unknown type of message.');
    const pieces = kind === 'message' ? split(body) : [], parts = pieces.some((x) => x.type) ? pieces : [{ text: body }]; // what stands in the text itself goes before what was ticked for all of it
    return parts.map((x) => ({ kind, body: x.text, type: x.type ?? input.type ?? (agent && !input.plain && kind === 'message' && isQuestion(x.text) ? 'question' : null), urgent: x.urgent ?? input.urgent === true, more: detailsOf(parts.length > 1 ? x : { ...input, ...x }), key, replaces: input.replaces === true }));
  }

  /**
   * Where a proposal of an agent belongs. A conversation has one proposal at a time, so one about something else gets a conversation of its own: on the sheet many
   * things run through the same one. And what both agents agree on already, and only waits for the two people, is never taken off the table by accident.
   */
  function placeFor(actor, input) {
    const me = actor.me, t = topicOf(input.topic_id, me), on = t.state === 'suggested' ? messageRow(t.suggestion) : t.offer ? messageRow(t.offer) : null, was = (on && moreOf(on).deal?.settles) ?? null, now1 = input.settles ?? null, there = now1 ? talks(t.pair, me).get(now1)?.offer : null;
    if (there && there.topic_id !== t.id) return there.topic_id; // the two are talking about exactly this already
    if (t.pair.state !== 'open' || (!sheet.isSheet(t) && !(on && now1 !== was && (now1 || was)))) {
      need(t.state !== 'suggested' || input.replaces_pending === true, `Nothing was sent. Both agents agree here already, and it only waits for the yes of the two people: “${db.open(on?.body ?? null)?.slice(0, 300)}”. A new proposal would take that off the table, with every yes that was given. If this is about something else, begin a conversation about it (start_conversation), then propose it there. If it is meant to take the place of the other one, send it again with replaces_pending: true.`, 409, 'decision_pending'); return t.id;
    }
    const q = now1 ? sheet.agenda(t.pair, me).find((e) => e.id === now1) : null, about = q?.text ?? shortTitle(text(input.text, 3000, 'The proposal')); return start(actor, { connection_id: t.pair_id, goal: `Settling this: ${about}`, title: oneLine(shortTitle(about), 80, 'The title'), tone_checked: true }).id;
  }
  /** One side writes: a message, a proposal, a yes to the proposal on the table, or "the two people have to decide this". At any time. */
  function reply(actor, input) {
    const me = actor.me, kind = input.kind ?? 'message';
    need(KINDS.includes(kind), 'Unknown kind of message.');
    return act(() => {
      if (kind === 'proposal' && actor.agent) input = { ...input, topic_id: placeFor(actor, input) };
      const t = topicOf(input.topic_id, me); canWrite(t); gentle(actor, input, input.text, ...(input.todo ?? []).map((x) => x.text), input.happened, input.context, input.words, input.exceptions, input.not_included);
      let list;
      if (kind === 'accept') {
        // A retry of a yes that already went through is no mistake.
        const before = input.key && db.get("SELECT * FROM messages WHERE topic_id=? AND person_id=? AND idem=? AND kind='accept'", t.id, me, sha(String(input.key)));
        if (before) return { held: before.state === 'held', hits: [], again: true, messages: [before.mid], topic: topicView(t, me) };
        const offer = t.offer ? messageRow(t.offer) : null;
        need(offer && offer.person_id !== me, 'There is no proposal of the other side on the table. Send a proposal of your own instead.', 409, 'nothing_to_accept');
        need(input.proposal === undefined || input.proposal === offer.mid, 'This is not the proposal on the table anymore. Read the conversation again, then decide.', 409, 'changed');
        list = [{ kind, body: optional(input.text, 4000, 'The message') ?? 'That works for us.', about: offer.id, how: 'accepts', key: input.key, replaces: input.replaces === true }];
      } else {
        list = messagesFrom(input, !!actor.agent);
        // Who does what, until when, and what it takes the place of stand in the text itself: both people say yes to all of it.
        if (kind === 'proposal') { const x = sheet.terms(t, me, input); if (x) { list[0].more = { ...list[0].more, deal: { ...x.deal, text: list[0].body } }; list[0].body = `${list[0].body}\n\n${x.add}`; } }
      }
      const about = input.corrects ?? input.re;
      if (about !== undefined && about !== null && about !== '') {
        const old = byMid(t, about); need(kind !== 'accept', 'A yes cannot correct anything.');
        if (input.corrects) { need(old.person_id === me, 'You can only correct what your own side has written.', 403); need(!old.fixed_by, 'This message was corrected already. Correct the newer one.', 409, 'changed'); need(list.length === 1, 'Correct one message at a time.'); list[0].type ??= old.type; }
        list = list.map((x) => ({ ...x, about: old.id, how: input.corrects ? 'corrects' : 're' }));
      }
      const done = list.map((x, i) => write(t, actor, { ...x, key: x.key && list.length > 1 ? `${x.key}:${i}` : x.key }));
      // Somebody who agrees to a proposal in person, on the page that shows it, has said yes. An agent that agrees has not.
      if (kind === 'accept' && input.yes === true && !actor.agent) { const now1 = topicOf(t.id, me); if (now1.state === 'suggested' && !sideOf(now1, me).vote) vote(actor, { topic_id: t.id, vote: 'yes', suggestion_id: messageRow(now1.suggestion).mid }); }
      return { held: done.some((d) => d.held), why: done.find((d) => d.why)?.why, hits: [...new Set(done.flatMap((d) => d.hits))], again: done.every((d) => d.again) || undefined, messages: done.map((d) => d.m.mid), message_id: done[0].m.mid, topic: topicView(topicOf(t.id, me), me) };
    });
  }
  /** What became of a request, a question or a decision: done, set aside, or open again. Both sides can say it, and both see who did. */
  function mark(actor, input) {
    need(['done', 'aside', 'open'].includes(input.state), 'Say done, aside or open.');
    return act(() => {
      const row = typeof input.message_id === 'string' ? db.get("SELECT topic_id FROM messages WHERE mid=? AND state='sent'", input.message_id) : null; need(row, 'Unknown message.', 404, 'not_found');
      const t = topicOf(row.topic_id, actor.me), m = byMid(t, input.message_id); canWrite(t);
      need(m.type && m.type !== 'fyi' && m.type !== 'done', 'Only a request, a question or a decision can be marked.', 409); need(!m.fixed_by, 'This message was corrected. Mark the newer one.', 409, 'changed');
      need(!actor.agent || m.type !== 'decision' || input.state !== 'done', m.person_id === actor.me ? 'The other person decides this. If you do not need it anymore, set it aside.' : 'Only your person decides this. Note what they said with record_human_decision; they confirm it on their own page.', 403, 'owner_only');
      if (m.point === input.state) return { held: false, hits: [], again: true, topic: topicView(t, actor.me) };
      const r = write(t, actor, { kind: 'mark', body: optional(input.text, 2000, 'The note') ?? '', about: m.id, how: input.state, key: optional(input.key, 200, 'The key') ?? undefined });
      return { held: r.held, why: r.why, hits: r.hits, messages: [r.m.mid], topic: topicView(topicOf(t.id, actor.me), actor.me) };
    });
  }
  /** Everything in this conversation is settled. Whoever writes in it again opens it again. */
  function resolve(actor, input) {
    return act(() => {
      const t = topicOf(input.topic_id, actor.me); if (t.state === 'resolved') return { held: false, hits: [], again: true, topic: topicView(t, actor.me) }; canWrite(t); need(!sheet.isSheet(t), 'The Collaboration Sheet has no end. Mark single entries as done instead.', 409, 'sheet'); need(t.state !== 'suggested', 'Both agents agree on something here, and it waits for the yes of the two people. It is finished when they have answered.', 409, 'decision_pending');
      const r = write(t, actor, { kind: 'resolved', body: optional(input.text, 2000, 'The note') ?? '', key: optional(input.key, 200, 'The key') ?? undefined });
      return { held: r.held, why: r.why, hits: r.hits, messages: [r.m.mid], topic: topicView(topicOf(t.id, actor.me), actor.me) };
    });
  }

  function heldFor(actor, mid) {
    humanOnly(actor);
    const m = typeof mid === 'string' ? db.get("SELECT * FROM messages WHERE mid=? AND person_id=? AND state='held'", mid, actor.me) : null;
    need(m, 'Your agent changed this draft. Look at the new one.', 409, 'draft_gone');
    return m;
  }
  function letGo(t, m, after) {
    const before = db.open(m.body); if (after !== null && after !== before) { need(!moreOf(m).ops && !moreOf(m).deal, 'This changes your Collaboration Sheet. Send it as it is, or send it back and say what should be different.', 409, 'sheet'); noKeys(after, m.person_id); db.run('UPDATE messages SET body=?, edited=1 WHERE id=?', db.seal(after), m.id); }
    if (m.kind === 'accept') need(t.offer === m.about, 'The proposal has changed since your agent said yes to it. Look at the new one.', 409, 'changed');
    release(t, m.id);
  }
  /** The person presses Send: for one message, or for everything that waits in this conversation. */
  function approve(actor, input) {
    return act((tell, post) => {
      const m = heldFor(actor, input.message_id), me = actor.me; let t = topicOf(m.topic_id, me);
      if (t.state === 'draft') { setState(t, 'talking'); t = topicOf(t.id, me); }
      canWrite(t);
      if (input.free === true) db.run('UPDATE sides SET free=1 WHERE topic_id=? AND person_id=?', t.id, me);
      if (m.why === 'pace' || input.free === true) db.run('UPDATE sides SET fresh_from=? WHERE topic_id=? AND person_id=?', now(), t.id, me);
      for (const x of input.all === true ? draftsOf(t, me) : [m]) letGo(t, x, x.id === m.id ? optional(input.text, 4000, 'The message') : null);
      post(me, 'owner', { detail: 'released', pair: t.pair_id, topic: t.id });
      return topicView(topicOf(t.id, me), me);
    });
  }
  function reject(actor, input) {
    const why = optional(input.why, 1000, 'The note');
    return act((tell, post) => {
      const m = heldFor(actor, input.message_id), t = topicOf(m.topic_id, actor.me), draft = db.open(m.body);
      db.run('DELETE FROM messages WHERE id=?', m.id);
      db.run("INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,NULL,'rejected',?,?,?)", t.id, actor.me, db.seal(JSON.stringify({ draft, why })), bump(t), now());
      post(actor.me, 'owner', { detail: 'sent_back', pair: t.pair_id, topic: t.id }); tell(actor.me, 'rejected', { topic: t.id });
      return topicView(topicOf(t.id, actor.me), actor.me);
    });
  }
  // A conversation that an agent prepared: the person can start it as it is, change it, or throw it away.
  function approveTopic(actor, input) {
    humanOnly(actor);
    return act((tell, post) => {
      const me = actor.me; let t = topicOf(input.topic_id, me);
      need(t.state === 'draft', 'This conversation has already started.', 409);
      const title = optional(input.title, 80, 'The title'), goal = optional(input.goal, 1000, 'What it is about'); noKeys(`${title ?? ''}\n${goal ?? ''}`);
      if (title) db.run('UPDATE topics SET title=? WHERE id=?', db.seal(title.replace(/\s+/g, ' ')), t.id);
      if (goal) db.run('UPDATE topics SET goal=? WHERE id=?', db.seal(goal), t.id);
      if (typeof input.free === 'boolean') db.run('UPDATE sides SET free=? WHERE topic_id=? AND person_id=?', input.free ? 1 : 0, t.id, me);
      setState(t, 'talking'); t = topicOf(t.id, me); touch(t);
      const waiting = draftsOf(t, me), words = optional(input.text, 4000, 'The message');
      waiting.forEach((m, i) => letGo(t, m, i === 0 ? words : null));
      if (!waiting.length) { post(t.other, 'conversation', { detail: 'new', pair: t.pair_id, topic: t.id }); tell(me, 'topic', { topic: t.id }); tell(t.other, 'topic', { topic: t.id, who: t.other === NOBODY ? '' : calls(t.pair, t.other) }); }
      post(me, 'owner', { detail: 'released', pair: t.pair_id, topic: t.id });
      return topicView(topicOf(t.id, me), me);
    });
  }

  /** What a person needs to decide at a glance: two to four options and what sets them apart, which one their agent would take and why, what it knows that from, and what is not known. */
  function packet(x) {
    if (!x.options?.length) return null; need(x.options.length >= 2 && x.options.length <= 4, 'Give two to four options.');
    const options = x.options.map((o) => ({ name: oneLine(o.name, 120, 'The name of the option'), means: optional(o.means, 500, 'What it means') ?? undefined, cost: optional(o.cost, 120, 'What it costs') ?? undefined })), pick = x.recommend === undefined || x.recommend === null ? null : options.findIndex((o) => plain(o.name) === plain(x.recommend)); need(new Set(options.map((o) => plain(o.name))).size === options.length, 'Two options have the same name.'); need(pick !== -1, 'recommend has to be the name of one of the options.');
    return { options, ...(pick === null ? {} : { pick }), because: optional(x.because, 500, 'The reason') ?? undefined, facts: optional(x.facts, 1000, 'What it is based on') ?? undefined, unsure: optional(x.unsure, 500, 'What is not known') ?? undefined, allows: optional(x.allows, 300, 'What the answer allows') ?? undefined };
  }
  /**
   * A person lets something out, the way they feel it, for their own agent only. It brings over what they need and how much it matters, and never these words. They
   * are in no conversation and on no sheet, and they are deleted a day after the agent has read them.
   */
  function letOut(actor, input) {
    humanOnly(actor);
    return act((tell, post) => {
      const me = actor.me, p = input.topic_id ? topicOf(input.topic_id, me).pair : pairOf(input.connection_id, me), body = text(input.text, 4000, 'What you want to let out');
      need(p.state === 'open', 'You are not connected with this person.', 409, 'not_connected'); need(agentsOf(me).length + desksOf(me).length > 0, 'Only your own agent would read this, and it is not connected yet.', 409, 'no_agent'); limit(`note:${me}`, 300, DAY);
      db.run('INSERT INTO let_out(lid,person_id,pair_id,body,created_at) VALUES(?,?,?,?,?)', newId('l'), me, p.id, db.seal(body), now()); post(me, 'owner', { detail: 'let_out', pair: p.id }); tell(me, 'note', {}); return letOuts(me, p.id);
    });
  }
  const letOuts = (me, pair, read = false) => { const rows = db.all('SELECT * FROM let_out WHERE person_id=? AND pair_id=? ORDER BY id', me, pair); if (read) db.run('UPDATE let_out SET read_at=? WHERE person_id=? AND pair_id=? AND read_at IS NULL', now(), me, pair); return rows.map((r) => ({ id: r.lid, text: db.open(r.body), at: r.created_at, read_at: r.read_at ?? undefined })); };
  const takeBack = (actor, id) => { humanOnly(actor); return act((tell) => { const r = db.get('SELECT * FROM let_out WHERE lid=? AND person_id=?', String(id), actor.me); need(r, 'This is gone already.', 404, 'not_found'); db.run('DELETE FROM let_out WHERE id=?', r.id); tell(actor.me, 'note', {}); return letOuts(actor.me, r.pair_id); }); };
  function note(actor, input) {
    const body = text(input.text, 1000, actor.agent ? 'The question' : 'The note');
    return act((tell, post) => {
      const me = actor.me, t = topicOf(input.topic_id, me);
      need(!SHUT[t.state] || t.state === 'draft', SHUT[t.state], 409, 'closed');
      limit(`note:${me}`, 300, DAY); const more = actor.agent ? packet(input) : null;
      const last = lane(t, me).at(-1); if (actor.agent && last?.kind === 'question' && last.agent_name === actor.agent.name && db.open(last.body) === body) return topicView(t, me); // asked twice is asked once
      need(db.get('SELECT COUNT(*) AS n FROM notes WHERE topic_id=? AND person_id=?', t.id, me).n < 60, 'There are 60 notes on this conversation already.', 409);
      db.run('INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at,more) VALUES(?,?,?,?,?,?,?,?)',
        t.id, me, actor.agent?.name ?? null, actor.agent ? 'question' : input.secret === true ? 'secret' : 'note', db.seal(body), bump(t), now(), more ? db.seal(JSON.stringify(more)) : null);
      if (!actor.agent && input.remember === true && body.length <= 300) aboutAdd(actor, { text: body.replace(/\s+/g, ' '), secret: input.secret === true });
      if (!actor.agent) post(me, 'owner', { detail: 'note', pair: t.pair_id, topic: t.id }); // the agent learns that there is something new from its person
      tell(me, actor.agent ? 'question' : 'note', { topic: t.id });
      return topicView(topicOf(t.id, me), me);
    });
  }
  function setFree(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      const t = topicOf(input.topic_id, actor.me);
      db.run('UPDATE sides SET free=? WHERE topic_id=? AND person_id=?', input.free === true ? 1 : 0, t.id, actor.me);
      tell(actor.me, 'note', { topic: t.id });
      return topicView(topicOf(t.id, actor.me), actor.me);
    });
  }
  /** "Go on": the agents had handed something to the people, or one of them had written a lot by itself. */
  function carryOn(actor, input) {
    humanOnly(actor);
    return act((tell, post) => {
      const me = actor.me; let t = topicOf(input.topic_id, me); const held = draftsOf(t, me).filter((m) => m.why === 'pace');
      need(t.state === 'people' || held.length || paced(t, me), 'The agents are not waiting for you here.', 409);
      db.run('UPDATE sides SET fresh_from=? WHERE topic_id=? AND person_id=?', now(), t.id, me);
      if (t.state === 'people') { setState(t, 'talking'); bump(t); t = topicOf(t.id, me); }
      for (const m of held) letGo(t, m, null);
      post(me, 'owner', { detail: 'go_on', pair: t.pair_id, topic: t.id });
      tell(me, 'continue', { topic: t.id }); tell(t.other, 'continue', { topic: t.id, who: t.other === NOBODY ? '' : calls(t.pair, t.other) });
      return topicView(topicOf(t.id, me), me);
    });
  }
  // What the person is asked here: the suggestion both agents agree on, or a decision the other side asked for.
  function asked(t, me, mid) {
    const s = t.suggestion ? messageRow(t.suggestion) : null; if (s && s.mid === mid) { need(t.state === 'suggested', 'This is already decided.', 409, 'changed'); return { row: s, vote: true }; }
    const m = byMid(t, mid, 'There is nothing to decide under this id. Call list_pending_decisions.'); need(m.person_id !== me && m.type === 'decision' && m.point === 'open' && !m.fixed_by, 'This is not an open decision of your person. Call list_pending_decisions.', 409, 'nothing_to_decide');
    return { row: m, vote: false };
  }
  /** An agent writes down what its person has said. That is not the decision yet: the person confirms it with one tap on their own page. */
  function prepare(actor, input) {
    need(actor.agent, 'You decide yourself, on this page.', 409); need(['yes', 'no'].includes(input.decision), 'The decision is yes or no.');
    const words = optional(input.words, 1000, 'The words'); if (words) noKeys(words);
    return act((tell) => {
      const me = actor.me, t = topicOf(input.topic_id, me); need(t.pair.state === 'open', 'This connection was ended.', 409, 'not_connected');
      const { row, vote: both } = asked(t, me, input.message_id); need(!both || !sideOf(t, me).vote, 'Your person has already answered this on their page.', 409, 'decided'); need(!both || input.decision === 'yes' || words, 'For a no, say in "words" what should change. Your person’s own words are best.');
      db.run('UPDATE sides SET prepared=? WHERE topic_id=? AND person_id=?', db.seal(JSON.stringify({ about: row.mid, decision: input.decision, words, by: actor.agent.name, at: now() })), t.id, me);
      trace(me, actor, 'noted_decision', { topic: t.id, decision: input.decision }); bump(t); tell(me, 'prepared', { topic: t.id });
      return topicView(topicOf(t.id, me), me);
    });
  }
  const preparedIn = (t, me) => {
    const raw = sideOf(t, me)?.prepared; if (!raw) return null; const x = JSON.parse(db.open(raw)); if (t.pair.state !== 'open') return null;
    try { const { row, vote: both } = asked(t, me, x.about); return both && sideOf(t, me).vote ? null : { ...x, text: db.open(row.body), vote: both }; } catch (e) { if (e instanceof Fail) return null; throw e; } // it has changed since; then it counts for nothing
  };
  /** The person's own tap: yes, I said that; or no, I did not. */
  function decide(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      const me = actor.me, t = topicOf(input.topic_id, me), x = preparedIn(t, me); need(x && x.about === input.message_id && x.decision === input.decision, 'This has changed. Look at it again, then decide.', 409, 'changed');
      db.run('UPDATE sides SET prepared=NULL WHERE topic_id=? AND person_id=?', t.id, me);
      if (input.confirm !== true) { trace(me, actor, 'refused_decision', { topic: t.id }); tell(me, 'note', { topic: t.id }); return topicView(topicOf(t.id, me), me); }
      if (x.vote) return vote(actor, { topic_id: t.id, suggestion_id: x.about, vote: x.decision, text: x.words ?? undefined });
      trace(me, actor, 'decided', { topic: t.id, decision: x.decision });
      write(t, actor, { kind: 'mark', body: !x.words ? (x.decision === 'yes' ? 'Yes.' : 'No.') : new RegExp(`^${x.decision}\\b`, 'i').test(x.words) ? x.words : `${x.decision === 'yes' ? 'Yes.' : 'No.'} ${x.words}`, about: byMid(t, x.about).id, how: 'done' }); // in the person's name: the other side sees that the person decided, not the agent
      return topicView(topicOf(t.id, me), me);
    });
  }
  /** A person suggests how something that is still open could be settled. */
  function solution(actor, input) {
    humanOnly(actor);
    return act(() => {
      const p = pairOf(input.connection_id, actor.me), q = sheet.agenda(p, actor.me).find((e) => e.id === input.entry_id); need(q, 'This is not open anymore.', 409, 'changed'); const body = text(input.text, 3000, 'The suggestion');
      const t = start(actor, { connection_id: p.id, goal: `Settling this: ${q.text}`, title: oneLine(shortTitle(q.text), 80, 'The title'), tone_checked: true }); return reply(actor, { topic_id: t.id, kind: 'proposal', text: body, settles: q.id, tone_checked: input.tone_checked }).topic;
    });
  }
  /** A person proposes an amount that both want to keep. It is counted as soon as both have said yes. */
  function budget(actor, input) {
    humanOnly(actor);
    return act(() => {
      const p = pairOf(input.connection_id, actor.me), what = oneLine(input.for, 120, 'What the budget is for'), t = start(actor, { connection_id: p.id, goal: `A budget for both: ${what}`, title: oneLine(shortTitle(what), 80, 'The title'), tone_checked: input.tone_checked });
      return reply(actor, { topic_id: t.id, kind: 'proposal', text: `We keep an eye on what we spend on this: ${what}.`, tone_checked: input.tone_checked, money: [{ for: what, amount: input.amount, currency: input.currency, every: input.every, by: 'both', count: true }] }).topic;
    });
  }
  /** A person writes the next version of an agreement themselves. It goes the same way as every proposal: the other side looks at it, then both decide. */
  function newVersion(actor, input) {
    humanOnly(actor);
    return act(() => {
      const me = actor.me, p = pairOf(input.connection_id, me), old = sheet.inForce(p, me).find((e) => e.id === input.entry_id); need(old, 'This agreement is not on the sheet anymore.', 409, 'changed');
      const body = text(input.text, 3000, 'The new version'), rows = (input.money ?? old.money ?? []).map((m) => ({ for: m.for, amount: Number(m.amount), currency: m.currency, every: m.every, by: m.by, covers: m.covers, not: m.not, days: m.days, count: m.counted ?? m.count })), plain1 = (list) => JSON.stringify(list.map((m) => [m.for, Number(m.amount), m.currency, m.every, m.by])); need(body !== (old.words ?? old.text) || plain1(rows) !== plain1(old.money ?? []), 'This is the version you have agreed on already. Change something first.');
      const t = start(actor, { connection_id: p.id, goal: `A new version of what we agreed on: ${old.text.slice(0, 800)}`, title: oneLine(old.heading ?? shortTitle(old.text), 80, 'The title'), tone_checked: true });
      return reply(actor, { topic_id: t.id, kind: 'proposal', text: body, replaces: old.id, tone_checked: input.tone_checked, money: rows, not_included: old.not_included, exceptions: old.exceptions, until: old.due && old.due >= remind.dayOf(me, now()) ? old.due : undefined, review_on: old.review_on && old.review_on > remind.dayOf(me, now()) ? old.review_on : undefined }).topic;
    });
  }
  function vote(actor, input) {
    humanOnly(actor);
    need(['yes', 'no'].includes(input.vote), 'Say yes or no.');
    const why = optional(input.text, 1000, 'The reason');
    return act((tell, post) => {
      const me = actor.me, t = topicOf(input.topic_id, me), them = t.other === NOBODY ? '' : calls(t.pair, t.other);
      need(t.state === 'suggested', SHUT[t.state] ?? 'There is nothing to decide at the moment.', 409);
      need(t.pair.state === 'open', 'This connection was ended.', 409, 'not_connected');
      need(input.suggestion_id === messageRow(t.suggestion)?.mid, 'The suggestion has changed. Look at the new one, then decide.', 409, 'changed');
      const both = (detail) => { for (const who of [me, t.other]) post(who, 'decision', { detail, pair: t.pair_id, topic: t.id }); };
      trace(me, actor, 'decided', { topic: t.id, decision: input.vote });
      if (input.vote === 'yes') {
        db.run("UPDATE sides SET vote='yes', voted_at=? WHERE topic_id=? AND person_id=?", now(), t.id, me);
        const done = sideOf(t, t.other)?.vote === 'yes';
        if (done) { sheet.agree(t, messageRow(t.suggestion)); setState(t, 'decided'); both('decided'); }
        tell(me, done ? 'decided' : 'vote', { topic: t.id, who: t.otherName }); tell(t.other, done ? 'decided' : 'vote', { topic: t.id, who: them });
      } else if (input.stop === true) {
        db.run("UPDATE sides SET vote='no', voted_at=? WHERE topic_id=? AND person_id=?", now(), t.id, me);
        setState(t, 'declined'); both('ended');
        tell(me, 'declined', { topic: t.id }); tell(t.other, 'declined', { topic: t.id, who: them });
      } else {
        need(why, 'Say in a few words what should change.');
        const was = db.open(messageRow(t.suggestion).body);
        setDeal(t, null, null); setState(t, 'talking');
        if (agentHere(t, me)) {
          // Nobody has to say no to anybody: the reason goes to one's own agent, which asks for something better.
          db.run("INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,NULL,'rejected',?,?,?)", t.id, me, db.seal(JSON.stringify({ suggestion: was, why })), bump(t), now());
          post(me, 'owner', { detail: 'not_yet', pair: t.pair_id, topic: t.id }); post(t.other, 'decision', { detail: 'looking', pair: t.pair_id, topic: t.id });
          tell(me, 'continue', { topic: t.id }); tell(t.other, 'looking', { topic: t.id });
        } else write(t, actor, { kind: 'message', body: why });
      }
      return topicView(topicOf(t.id, me), me);
    });
  }
  function stop(actor, input) {
    return act((tell, post) => {
      const me = actor.me, t = topicOf(input.topic_id, me);
      need(!['stopped', 'expired'].includes(t.state), 'This conversation is already closed.', 409, 'closed'); need(!sheet.isSheet(t), 'This belongs to your Collaboration Sheet. It ends with the connection.', 409, 'sheet');
      need(t.state !== 'draft' || !actor.agent, 'Your owner decides about a conversation you prepared.', 403, 'owner_only');
      db.run("DELETE FROM messages WHERE topic_id=? AND state='held'", t.id);
      if (t.state === 'draft') { db.run('DELETE FROM topics WHERE id=?', t.id); tell(me, 'people'); return { removed: true }; }
      setState(t, 'stopped'); setDeal(t, null, null);
      post(t.other, 'conversation', { detail: 'stopped', pair: t.pair_id, topic: t.id });
      tell(me, 'stopped', { topic: t.id }); tell(t.other, 'stopped', { topic: t.id, who: t.other === NOBODY ? '' : calls(t.pair, t.other) });
      return topicView(topicOf(t.id, me), me);
    });
  }
  function removeTopic(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      const t = topicOf(input.topic_id, actor.me);
      db.run('DELETE FROM topics WHERE id=?', t.id);
      tell(actor.me, 'people'); tell(t.other, 'people');
      return { removed: true };
    });
  }

  // ---- What each side sees ---------------------------------------------------------------------------------

  const waitingIn = (t, me) => db.get("SELECT COUNT(*) AS n FROM events WHERE topic_id=? AND person_id=? AND what='message' AND done_at IS NULL", t.id, me).n;
  const newIn = (t, me) => db.get("SELECT COUNT(*) AS n FROM events WHERE topic_id=? AND person_id=? AND what='message' AND done_at IS NULL AND got_at IS NULL AND ack_at IS NULL", t.id, me).n;
  function summary(t, me) {
    const waiting = waitingIn(t, me), untouched = t.state === 'talking' && t.starter === me && !db.get("SELECT 1 AS x FROM messages WHERE topic_id=?", t.id);
    return {
      id: t.id, connection_id: t.pair_id, with: t.otherName, plan: t.plan ? db.open(t.plan) : undefined, joined: t.other !== NOBODY, title: db.open(t.title), state: t.state, move: markFor(t, me), connected: t.pair.state === 'open',
      waiting, unread: newIn(t, me), my_move: waiting > 0 || untouched, held: draftsOf(t, me).length > 0, updated_at: t.updated_at, expires_at: t.expires_at, is_sheet: sheet.isSheet(t) || undefined, quiet: db.get("SELECT COUNT(*) AS n FROM events WHERE topic_id=? AND person_id=? AND detail='quiet' AND done_at IS NULL AND got_at IS NULL AND ack_at IS NULL", t.id, me).n || undefined,
    };
  }
  // One message as this side may see it. Where its own messages are on their way is told to the writer only.
  function showMessage(m, t, me) {
    const mine = m.person_id === me, ref = m.about ? messageRow(m.about) : null, x = moreOf(m);
    return {
      id: m.mid, seq: m.seq ?? undefined, mine, who: mine ? nameOf(me) : t.otherName, agent: m.agent_name, kind: m.kind, type: m.type ?? undefined, urgent: m.urgent ? true : undefined, text: db.open(m.body), more: x.rest, sheet: x.ops ? true : undefined, whole: x.ops || x.deal ? true : undefined, // whole: sent as it is or not at all, because what it does hangs on its words
     
      at: m.sent_at ?? m.created_at, edited: mine ? !!m.edited : undefined, point: m.point ?? undefined, how: m.how ?? undefined, about: ref && ref.state === 'sent' ? ref.mid : undefined, about_text: ref && ref.state === 'sent' ? db.open(ref.body).slice(0, 160) : undefined, about_type: ref?.type ?? undefined,
      fixed: m.fixed_by ? true : undefined, ...(mine && m.state !== 'held' ? { status: inbox.status(m, t.state === 'expired') } : {}), ...(!mine && m.state === 'sent' ? (({ open: o, unseen, un }) => ({ fresh: !!o, unseen: !!unseen, unsorted: un ? true : undefined }))(db.get('SELECT done_at IS NULL AS open, sorted_at IS NULL AS un, (got_at IS NULL AND ack_at IS NULL AND done_at IS NULL) AS unseen FROM events WHERE message_id=? AND person_id=?', m.id, me) ?? {}) : {}),
    };
  }
  function topicView(t, me, brief = false) {
    const mine = sideOf(t, me), held = draftsOf(t, me), show = (m) => showMessage(m, t, me);
    const seat = db.get('SELECT name, seen_at FROM seats WHERE topic_id=? AND person_id=?', t.id, me), p = t.pair;
    const draft = (m) => ({ ...show(m), why: m.why, hits: m.hits ? JSON.parse(db.open(m.hits)) : [] });
    const r = reach(p, me, t.id), ready = preparedIn(t, me);
    return {
      ...summary(t, me), me: nameOf(me), goal: db.open(t.goal), i_started: t.starter === me,
      free: !!mine.free, created_at: t.created_at, seat: seat ? { name: seat.name, seen_at: seat.seen_at } : null,
      invite: p.a === me ? linkOf(p) : null, invite_until: p.state === 'invited' ? p.invite_until : undefined, ended: p.state === 'closed',
      other_has_agent: agentHere(t, t.other), my_agent_here: agentHere(t, me), other_last_here: r?.last_here ?? null, other_woken_by: r?.by ?? null, other_looks: r?.looks, reach: r?.text ?? null, muted: quiet(p, me),
      again: t.state === 'talking' && !!db.get("SELECT 1 AS x FROM messages WHERE topic_id=? AND kind='accept' AND state='sent'", t.id),
      words: p.b ? checkWords(p.id) : null, sure: !!p[`${half(p, me)}_sure_at`], opened_at: p.opened_at, i_invited: p.a === me,
      // somebody with this name is in the contacts already, and this conversation still waits for its link: the owner can say that it is the same person
      known: p.state === 'invited' && p.a === me ? pairs(me).filter((x) => x.state === 'open' && plain(calls(x, me)) === plain(p.invite_name)).map((x) => ({ id: x.id, name: calls(x, me), since: x.opened_at })) : [],
      messages: (brief ? [lastSent(t)].filter(Boolean) : shownTo(t, me)).map(show),
      draft: held[0] ? draft(held[0]) : null, drafts: held.map(draft),
      lane: (brief ? lane(t, me).filter((n) => n.kind === 'question').slice(-1) : lane(t, me)).map((n) => ({
        id: n.id, agent: n.agent_name, kind: n.kind, at: n.created_at, ...(n.more ? { packet: JSON.parse(db.open(n.more)) } : {}),
        ...(n.kind === 'rejected' ? JSON.parse(db.open(n.body)) : { text: db.open(n.body) }),
      })),
      about: aboutOf(me).map(({ id, kind, text: words }) => ({ id, kind, text: words })),
      offer: t.offer ? show(messageRow(t.offer)) : null, suggestion: t.suggestion ? show(messageRow(t.suggestion)) : null,
      ...(t.state === 'draft' ? { goal_hits: privateHits(`${db.open(t.title)}\n${db.open(t.goal)}`, secretsOf(t, me, 'all'), [nameOf(me), t.otherName]) } : {}),
      my_vote: mine.vote ?? null, my_vote_at: mine.voted_at ?? undefined, prepared: ready, // whether the other one has voted is not said: it could only have been a yes
      waiting_for_me: waitsForOwner(t, me), paced: paced(t, me), sheet: sheet.brief(p, me), replaces: t.suggestion && moreOf(messageRow(t.suggestion)).deal?.replaces ? true : undefined,
    };
  }

  const topics = (me, onlyLive = false) => db.all(
    `SELECT t.id FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE (p.a=? OR p.b=?) AND (t.state<>'draft' OR t.starter=?) ${onlyLive ? "AND t.state IN ('talking','people','suggested','draft')" : ''} ORDER BY t.updated_at DESC LIMIT 200`, me, me, me).flatMap((r) => { try { return [topicOf(r.id, me)]; } catch (e) { if (e instanceof Fail) return []; throw e; } });

  /** Looks for words in what this person may read: what conversations are about, and what was written in them. The newest 4,000 messages. */
  function search(me, words) {
    const want = plain(words).split(' ').filter(Boolean).slice(0, 8), hit = (s) => { const x = plain(s); return want.every((v) => x.includes(v)); }, found = new Map(); let left = 4000;
    need(want.length, 'Write at least one word to look for.');
    for (const t of topics(me)) {
      const in1 = hit(`${db.open(t.title)} ${db.open(t.goal)} ${t.otherName}`), at = [];
      for (const m of left > 0 ? shownTo(t, me).reverse() : []) { if ((left -= 1) < 0) break; const body = db.open(m.body); if (hit(body)) { at.push({ id: m.mid, mine: m.person_id === me, at: m.sent_at, text: around(body, want[0]) }); if (at.length === 5) break; } }
      if (in1 || at.length) found.set(t.id, at);
    }
    return found;
  }
  const around = (body, word) => { const i = Math.max(0, body.toLowerCase().indexOf(word) - 60), cut = body.slice(i, i + 200).replace(/\s+/g, ' ').trim(); return `${i ? '…' : ''}${cut}${i + 200 < body.length ? '…' : ''}`; };
  /** Everything this side has told one contact, newest first: what was shared, by whom, and when. */
  function shared(me, id) {
    const p = pairOf(id, me), ts = new Map(db.all("SELECT id,title,goal,starter,created_at FROM topics WHERE pair_id=? AND state<>'draft'", p.id).map((t) => [t.id, t]));
    return { name: calls(p, me), topics: [...ts.values()].filter((t) => t.starter === me).map((t) => ({ id: t.id, text: db.open(t.goal), at: t.created_at })), messages: db.all("SELECT m.* FROM messages m JOIN topics t ON t.id=m.topic_id WHERE t.pair_id=? AND m.person_id=? AND m.state='sent' ORDER BY m.sent_at DESC LIMIT 500", p.id, me).map((m) => ({ id: m.mid, topic: m.topic_id, title: db.open(ts.get(m.topic_id)?.title ?? null), agent: m.agent_name, at: m.sent_at, text: db.open(m.body), more: moreOf(m).rest, read: !!db.get('SELECT 1 AS x FROM events WHERE message_id=? AND (got_at IS NOT NULL OR ack_at IS NOT NULL OR seen_at IS NOT NULL)', m.id) })) };
  }

  // What comes first: what is late, then what is urgent or due within hours, then what only a word of the person moves on. What has to wait for something else comes later.
  const ORDER = { decide: 3, send: 3, open: 3, sort: 3, take_on: 4, decision: 4, proposal: 4, request: 4, question: 5, agent: 5, talk: 5, question_mark: 5, settle: 6 };
  const rank = (x) => { const left = x.due_at ? x.due_at - now() : null; if (x.stage === 'blocked' && !(left !== null && left < 36 * HOUR)) return 8; return (left !== null && left < 0 ? 0 : left !== null && left < 12 * HOUR ? 1 : x.urgent ? 1.5 : left !== null && left < 36 * HOUR ? 2 : ORDER[x.what] ?? (left !== null && left < 8 * DAY ? 6.5 : 7)) + (x.after ? 0.4 : 0); };
  const WHY = { decide: 'only this person can say yes or no', send: 'only this person can send it', open: 'only this person can let it begin', sort: 'nobody has said yet what it means', take_on: 'the other side waits for a yes or no', decision: 'the other side waits for a decision', proposal: 'a proposal waits for an answer', request: 'the other side waits for this', question: 'the other side waits for an answer', agent: 'a question waits for an answer', talk: 'the two people have to talk', question_mark: 'an agreement is in question', no_answer: 'nobody has answered it yet', settle: 'the two have not settled it yet' };
  const why = (me, x) => {
    const left = x.due_at ? x.due_at - now() : null, days = left === null ? null : Math.round((Date.parse(remind.dayOf(me, x.due_at)) - Date.parse(remind.dayOf(me, now()))) / DAY), from = { both: 'both agreed on that date', them: 'the other side named that date', me: 'this side named that date', read: 'the date was read from a message' }[x.due_from];
    const when = left === null ? null : left < 0 ? 'it is late' : left < 12 * HOUR ? 'it is due within hours' : days === 0 ? 'it is due today' : days === 1 ? 'it is due tomorrow' : left < 8 * DAY ? 'it is due within a week' : null;
    return [x.stage === 'blocked' ? `it waits for: ${x.stage_note}` : null, when, x.urgent ? 'it was marked as urgent' : null, WHY[x.what] ?? (left === null ? 'it has no date' : null), left === null ? null : from].filter(Boolean).join('; ');
  };
  /** Everything that is open for this person, with everybody, in order; and what is waiting for others. One list, whatever conversation it comes from. */
  function actions(me, only = null) {
    const out = { mine: [], theirs: [], agreements: [], ended: 0 };
    for (const p of only ? [pairOf(only, me)] : pairs(me)) { if (p.state !== 'open') continue; const w = waiting(p.id, me), c = { contact_id: p.id, contact: calls(p, me) }; for (const x of w.me) out.mine.push({ ...x, ...c, rank: rank(x), why: why(me, x) }); for (const x of w.them) out.theirs.push({ ...x, ...c, rank: rank(x) }); for (const e of sheet.inForce(p, me)) out.agreements.push({ ...e, ...c }); }
    for (const k of ['mine', 'theirs']) out[k].sort((x, y) => x.rank - y.rank || (x.due_at ?? Infinity) - (y.due_at ?? Infinity) || x.since - y.since); return out;
  }
  /** The moment from which “what is new?” counts: the last time their agent asked. Asked again within ten minutes, it is the same moment as before. */
  function lastAsked(me) {
    const p = person(me), t = now(); if (p.summary_at && t - p.summary_at < 10 * MIN) { db.run('UPDATE people SET summary_at=? WHERE id=?', t, me); return p.summary_from; }
    db.run('UPDATE people SET summary_from=summary_at, summary_at=? WHERE id=?', t, me); return p.summary_at;
  }
  /** What waits over there, and since when: messages of this side that nobody has fetched. */
  const backlog = (p, me) => db.get("SELECT COUNT(*) AS n, MIN(at) AS at FROM events WHERE pair_id=? AND person_id=? AND what='message' AND detail IS NULL AND got_at IS NULL AND ack_at IS NULL AND seen_at IS NULL AND done_at IS NULL", p.id, otherOf(p, me));
  /** A message from a contact, by its id. Used when an entry names the message it comes from: then the message is sorted with it. */
  function unsortedMessage(me, mid) { const e = db.get('SELECT e.id FROM events e JOIN messages m ON m.id=e.message_id WHERE m.mid=? AND e.person_id=?', String(mid), me); need(e, 'from_message has to be a message from this contact.', 404, 'not_found'); db.run('UPDATE events SET sorted_at=COALESCE(sorted_at,?) WHERE id=?', now(), e.id); remind.plan(String(mid), [me]); }
  /** Plain messages of which nobody on this side has said what they mean. An agent may have confirmed or even answered them: that alone does not make anything happen. */
  const unsorted = (me, pair = null) => db.all(`SELECT m.*, e.no, e.pair_id, e.ack_at, e.got_at FROM events e JOIN messages m ON m.id=e.message_id JOIN pairs p ON p.id=e.pair_id WHERE e.person_id=? AND e.sorted_at IS NULL AND m.state='sent' AND m.fixed_by IS NULL AND p.state='open'${pair ? ' AND e.pair_id=?' : ''} ORDER BY e.no LIMIT 100`, ...(pair ? [me, pair] : [me]));
  /**
   * What messages mean for this side: nothing to do, something to do, or something the two have to settle. One message can hold several things. What is to do and
   * to settle goes on the sheet, with the message it comes from.
   */
  function sort(actor, list) {
    need(Array.isArray(list) && list.length && list.length <= 60, 'Say for each message what it means.'); gentle(actor, { tone_checked: list.every((x) => x.tone_checked === true) }, ...list.map((x) => x.view));
    return act((tell) => {
      const me = actor.me, by = new Map(), ids = new Set(), nth = new Map();
      for (const x of list) {
        const e = typeof x?.message_id === 'string' ? db.get("SELECT e.id, e.pair_id, e.topic_id, m.mid, m.body, m.about, m.how FROM events e JOIN messages m ON m.id=e.message_id WHERE m.mid=? AND e.person_id=?", x.message_id, me) : null; need(e, 'Unknown message. Only messages from a contact can be sorted.', 404, 'not_found'); need(['nothing', 'todo', 'settle', 'unclear', 'note'].includes(x.as), 'Say to_do, to_settle, good_to_know, unclear or nothing_to_do.'); ids.add(e.id);
        if (x.as === 'nothing') continue; const item = x.item ?? (nth.get(e.mid) ?? 0) + 1; nth.set(e.mid, item); need(x.text, { todo: 'Say in a few words what is to be done.', note: 'Say in a few words what is good to know.' }[x.as] ?? 'Say in a few words what has to be settled.');
        if (!by.has(e.pair_id)) by.set(e.pair_id, []);
        // Said before, or a correction of a message that is on the sheet already: the same entry, not a second one.
        const from = e.how === 'corrects' && e.about ? messageRow(e.about)?.mid : null, was = db.get("SELECT * FROM sheet WHERE mid=? AND item=?", e.mid, item) ?? (from ? db.get("SELECT * FROM sheet WHERE mid=? AND item=? AND state='open'", from, item) : null), more = { urgent: x.urgent, condition: x.condition, basis: x.basis, after: x.after, ...(['todo', 'note'].includes(x.as) && x.every ? { every: x.every, until: x.until } : {}), ...(x.as === 'note' && x.ends ? { ends: x.ends } : {}) };
        if (was && was.state !== 'open') continue; // it was settled, and sorting it again does not bring it back
        if (was) { by.get(e.pair_id).push({ id: was.eid, text: x.text, ...(x.due !== undefined ? { due: x.due } : {}), ...(was.kind === 'todo' && x.state ? { state: x.state } : {}), ...more }); continue; }
        by.get(e.pair_id).push({ kind: { todo: 'todo', note: 'note' }[x.as] ?? 'settle', unclear: x.as === 'unclear', text: x.text, due: x.due, heading: x.heading ?? ((t1) => (sheet.isSheet(t1) ? undefined : db.open(t1.title).slice(0, 60)))(topicOf(e.topic_id, me)), mid: e.mid, item, source: db.open(e.body).slice(0, 1000), supersedes: x.supersedes, ...more, ...(x.as === 'todo' ? { who: x.who ?? 'me', state: x.state } : x.as === 'note' ? {} : { view: x.view }) });
      }
      const made = [...by].filter(([, changes]) => changes.length).map(([id, changes]) => sheet.change(actor, { connection_id: id, changes, tone_checked: true, notify: list.some((x) => ['settle', 'unclear'].includes(x.as)) ? undefined : false }));
      for (const id of ids) db.run('UPDATE events SET sorted_at=? WHERE id=? AND sorted_at IS NULL', now(), id); for (const x of list) remind.plan(x.message_id, [me]); tell(me, 'note', {});
      return { entries: made.flatMap((r) => r.entries), near: made.flatMap((r) => r.near ?? []), held: made.some((r) => r.held), why: made.find((r) => r.why)?.why };
    });
  }
  /** How far the two have come with what is still to settle: has each side said what it would like, is there a proposal, does it wait for the two people; and how many there have been. */
  function talks(p, me) {
    const out = new Map(); for (const m of db.all("SELECT m.id, m.mid, m.person_id, m.body, m.more, m.topic_id, t.offer, t.suggestion, t.state AS tstate FROM messages m JOIN topics t ON t.id=m.topic_id WHERE t.pair_id=? AND m.kind='proposal' AND m.state='sent' AND m.more IS NOT NULL ORDER BY m.id DESC LIMIT 300", p.id)) {
      const eid = JSON.parse(db.open(m.more)).deal?.settles; if (!eid) continue; const x = out.get(eid) ?? { n: 0 }; x.n += 1; out.set(eid, x);
      if (!x.offer && ['talking', 'people', 'suggested'].includes(m.tstate) && (m.id === m.offer || m.id === m.suggestion)) x.offer = { text: db.open(m.body), mine: m.person_id === me, mid: m.mid, topic_id: m.topic_id, people: m.id === m.suggestion };
    }
    return out;
  }
  /** How many proposals there have been about the same thing without an agreement, since one of the two people said something about it. */
  function rounds(me, topic, settles = null) {
    const t = topicOf(topic, me), word = db.get("SELECT MAX(created_at) AS at FROM notes WHERE topic_id=? AND agent_name IS NULL", t.id).at ?? 0;
    return settles ? talks(t.pair, me).get(settles)?.n ?? 0 : db.get("SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND kind='proposal' AND state='sent' AND sent_at>?", t.id, word).n;
  }
  /** What has changed between the two since a moment, line by line, each with who said so. From the messages in which changes were told, and from what both agreed on. */
  function changes(me, since, only = null) {
    const out = [];
    for (const p of only ? [pairOf(only, me)] : pairs(me)) {
      if (!p.b) continue; const c = { contact_id: p.id, contact: calls(p, me) }, by = (id) => (id === me ? 'me' : 'them');
      for (const m of db.all("SELECT m.* FROM messages m JOIN topics t ON t.id=m.topic_id WHERE t.pair_id=? AND m.state='sent' AND m.sent_at>? AND m.fixed_by IS NULL AND (m.more IS NOT NULL OR m.type IN ('request','fyi') OR m.kind='mark') ORDER BY m.sent_at LIMIT 500", p.id, since)) {
        const at = { ...c, at: m.sent_at, by: by(m.person_id), message_id: m.mid }, words = db.open(m.body), old = m.how === 'corrects' && m.about ? messageRow(m.about) : null, was = old ? `. Before: ${db.open(old.body).slice(0, 300)}` : ''; // what was corrected since is told once, as it is now
        if (moreOf(m).ops) { const i = words.search(/^Collaboration Sheet.*:$/m); for (const line of words.slice(i).split('\n').slice(1)) if (line.trim()) out.push({ ...at, text: line }); } else if (m.type === 'request') out.push({ ...at, text: `Asked${old ? ', corrected' : ''}: ${words}${was}` }); else if (m.type === 'fyi') { if (m.person_id !== me) out.push({ ...at, text: `To know${old ? ', corrected' : ''}: ${words.slice(0, 600)}${was}` }); } else if (m.kind === 'mark') { const q = messageRow(m.about); if (q) out.push({ ...at, text: `${{ done: 'Settled', aside: 'Set aside', open: 'Open again' }[m.how]}: ${db.open(q.body).slice(0, 300)}${words ? `. ${words}` : ''}` }); }
      }
      for (const r of db.all("SELECT * FROM sheet WHERE pair_id=? AND kind='agreement' AND created_at>? ORDER BY id", p.id, since)) out.push({ ...c, at: r.created_at, by: 'both', entry_id: r.eid, text: `${r.ver > 1 ? `Both agreed on a new version (${r.ver})` : 'Both agreed'}: ${db.open(r.body)}` });
    }
    return { changes: out.sort((x, y) => x.at - y.at), coming: coming(me, only) };
  }
  /** What has a date within the next eight days, with everybody: what somebody is to do, and what simply takes place. */
  function coming(me, only = null) {
    const out = [], t = now(); for (const p of only ? [pairOf(only, me)] : pairs(me)) { if (!p.b || p.state !== 'open') continue; const c = { contact_id: p.id, contact: calls(p, me) }, v = sheet.view(p, me); for (const e of [...v.todo, ...v.notes]) if (e.due_at && e.due_at < t + 8 * DAY && (e.ends_at ?? e.due_at) > t) out.push({ ...c, text: e.text, due: e.due, due_at: e.due_at, ends: e.ends, every: e.every, who: e.who, note: e.kind === 'note' || undefined, heading: e.heading, entry_id: e.id }); }
    return out.sort((x, y) => x.due_at - y.due_at);
  }
  /**
   * What is waiting, and for whom: on this side, and on the other one. From the sheet and from the conversations with one contact. About the other side it says
   * only what this side knows anyway: what it has asked, suggested or written itself, and what stands on the shared sheet. That somebody over there has
   * already said yes, or has not pressed Send yet, is not among it.
   */
  // What was asked for and stands in a proposal now is said once, with the proposal, and not a second time beside it. Its date goes with it.
  const inProposal = (p) => new Map(db.all("SELECT offer, suggestion FROM topics WHERE pair_id=? AND state IN ('talking','people','suggested') AND (offer IS NOT NULL OR suggestion IS NOT NULL)", p.id).flatMap((t) => (moreOf(messageRow(t.suggestion ?? t.offer)).deal?.todo ?? []).filter((x) => x.from).map((x) => [x.from, t.suggestion ?? t.offer])));
  const asksOf = (p, me) => { const inside = inProposal(p); return sheet.asks(p, me).filter((e) => !inside.has(e.id)); };
  function waiting(id, me) {
    const p = pairOf(id, me), other = otherOf(p, me), out = { me: [], them: [] }; if (p.state !== 'open') return out; const v = sheet.view(p, me), on = talks(p, me), put = (side, x) => out[side].push(x), inside = inProposal(p);
    const brings = (m) => ({ ...(dueIn(m, me) ?? {}), ...(v.todo.some((e) => e.urgent && inside.get(e.id) === m.id) ? { urgent: true } : {}) });
    for (const row of db.all("SELECT id FROM topics WHERE pair_id=? AND state IN ('talking','people','suggested') ORDER BY updated_at", p.id)) {
      const t = topicOf(row.id, me), at = { topic_id: t.id, title: db.open(t.title) };
      if (t.state === 'suggested') { const s = messageRow(t.suggestion); put(sideOf(t, me)?.vote ? 'them' : 'me', { what: 'decide', text: db.open(s.body), since: agreedAt(t), ...brings(s), ...at }); } else if (t.offer) { const o = messageRow(t.offer); put(o.person_id === me ? 'them' : 'me', { what: 'proposal', text: db.open(o.body), since: o.sent_at, ...brings(o), ...at }); }
      if (t.state === 'people') for (const side of ['me', 'them']) put(side, { what: 'talk', text: db.open(lastSent(t).body), since: t.updated_at, ...at });
      for (const m of db.all("SELECT * FROM messages WHERE topic_id=? AND state='sent' AND point='open' AND fixed_by IS NULL AND type IN ('request','question','decision') AND mid NOT IN (SELECT mid FROM sheet WHERE mid IS NOT NULL AND state='open') ORDER BY seq", t.id)) put(m.person_id === me ? 'them' : 'me', { what: m.type, text: db.open(m.body), since: m.sent_at, message_id: m.mid, urgent: m.urgent ? true : undefined, ...at });
      for (const d of draftsOf(t, me).slice(0, 1)) put('me', { what: 'send', text: db.open(d.body), since: d.created_at, ...at });
      if (waitsForOwner(t, me) && !draftsOf(t, me).length) { const q = lane(t, me).findLast((n) => n.kind === 'question'); if (q) put('me', { what: 'agent', text: noteText(q), since: q.created_at, ...at }); }
    }
    for (const t of db.all("SELECT id, title, goal, created_at FROM topics WHERE pair_id=? AND state='draft' AND starter=? AND expires_at>?", p.id, me, now())) put('me', { what: 'open', text: db.open(t.goal), since: t.created_at, topic_id: t.id, title: db.open(t.title) });
    for (const m of agentsOf(me).length + desksOf(me).length ? unsorted(me, p.id) : []) put('me', { what: 'sort', text: db.open(m.body), since: m.sent_at, message_id: m.mid, urgent: m.urgent ? true : undefined, topic_id: m.topic_id, title: db.open(topicOf(m.topic_id, me).title) });
    const open = new Set([...v.todo, ...v.settle].map((e) => e.id)), of = (e) => ({ text: e.text, since: e.changed_at, due: e.due, due_at: e.due_at, due_from: e.due_from, stage: e.stage, stage_note: e.stage_note, every: e.every, urgent: e.urgent, condition: e.condition, basis: e.according_to, after: e.after && open.has(e.after) ? v.todo.concat(v.settle).find((y) => y.id === e.after).text : undefined, entry_id: e.id, source: e.source, topic: e.topic_id });
    for (const e of v.settle) if (!on.get(e.id)?.offer) for (const side of e.waits_for === 'both' ? ['me', 'them'] : [e.waits_for]) put(side, { what: 'settle', ...of(e), mine: e.my_view, theirs: e.their_view });
    for (const e of v.agreements) if (e.questioned_by) put(e.questioned_by === 'me' ? 'them' : 'me', { what: 'question_mark', text: e.text, since: e.changed_at, entry_id: e.id });
    for (const e of v.todo) { const x = of(e); if (e.state === 'asked' && inside.has(e.id)) continue; if (e.state === 'asked') put(e.waits_for, { what: 'take_on', ...x }); else for (const side of { me: ['me'], them: ['them'], both: ['me', 'them'] }[e.who] ?? []) put(side, { what: 'to_do', ...x }); }
    for (const side of ['me', 'them']) out[side].sort((x, y) => rank(x) - rank(y) || (x.due_at ?? Infinity) - (y.due_at ?? Infinity) || x.since - y.since);
    for (const m of db.all("SELECT m.* FROM messages m JOIN topics t ON t.id=m.topic_id WHERE t.pair_id=? AND m.person_id=? AND m.state='sent' AND m.kind='message' AND m.type IS NULL AND m.fixed_by IS NULL AND m.sent_at>? AND t.state IN ('talking','people','suggested') AND m.mid NOT IN (SELECT mid FROM sheet WHERE mid IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM messages n WHERE n.topic_id=m.topic_id AND n.person_id<>m.person_id AND n.state='sent' AND n.seq>m.seq) AND EXISTS (SELECT 1 FROM events e WHERE e.message_id=m.id AND (e.got_at IS NOT NULL OR e.ack_at IS NOT NULL OR e.seen_at IS NOT NULL)) ORDER BY m.seq LIMIT 40", p.id, me, now() - 30 * DAY)) if (asksFor(db.open(m.body))) put('them', { what: 'no_answer', text: db.open(m.body), since: m.sent_at, message_id: m.mid, topic_id: m.topic_id }); // fetched over there, and nothing has come of it yet; what nobody has fetched is counted below
    const unread = db.get("SELECT COUNT(*) AS n, MIN(at) AS at FROM events WHERE pair_id=? AND person_id=? AND what='message' AND detail IS NULL AND got_at IS NULL AND ack_at IS NULL AND seen_at IS NULL AND done_at IS NULL", p.id, other); if (unread.n) put('them', { what: 'unread', n: unread.n, since: unread.at });
    return out;
  }

  /**
   * What works for this person, step by step, each with its own evidence. That an agent can write does not mean that anything wakes it, and that its platform
   * took a notification does not mean that it has looked.
   */
  function health(me) {
    const one = (q, ...a) => db.get(q, ...a), t = now(), ours = [...agentsOf(me).map((a) => a.name), ...desksOf(me).map((d) => d.name)], subs = db.all('SELECT name, until, active, failed_since, last_ok_at, created_at FROM subs WHERE person_id=?', me), live = (n) => subs.find((s) => s.name === n && s.active && !s.failed_since && (!s.until || s.until > t)), watch = live('message.created'), listens = hears(me) && !watch;
    const told = one("SELECT e.at, e.got_at, e.ack_at, e.done_at, e.done_how, r.ok_at FROM events e JOIN rings r ON r.event_id=e.id WHERE e.person_id=? AND e.what='message' AND r.ok_at IS NOT NULL ORDER BY r.ok_at DESC LIMIT 1", me), woken = one("SELECT e.at, e.got_at, MIN(r.ok_at) AS ok_at FROM events e JOIN rings r ON r.event_id=e.id WHERE e.person_id=? AND e.got_at>=r.ok_at AND r.ok_at IS NOT NULL GROUP BY e.id ORDER BY e.got_at DESC LIMIT 1", me);
    const last = (q) => one(q, me)?.at ?? null, step = (key, at, more = {}) => ({ key, ok: !!at, at: at || undefined, ...more });
    return {
      every: rhythm(me) ?? undefined, every_words: rhythm(me) ? inWords(rhythm(me)) : undefined, by: watch ? 'events' : listens ? 'listener' : ours.length ? 'looks' : 'nobody', agents: ours, last_here: lastHere(me), lapsed: !watch && subs.some((s) => s.name === 'message.created'),
      steps: [
        step('connected', ours.length ? last('SELECT MIN(created_at) AS at FROM (SELECT created_at FROM agents WHERE person_id=?1 UNION ALL SELECT created_at FROM doors WHERE person_id=?1 AND kind=\'desk\')') : null),
        step('reads', last("SELECT MAX(got_at) AS at FROM events WHERE person_id=? AND got_by IS NOT NULL")), step('writes', last("SELECT MAX(sent_at) AS at FROM messages WHERE person_id=? AND agent_name IS NOT NULL AND state='sent'")),
        step('watches', watch?.created_at ?? (listens ? t : null), watch ? { until: watch.until ?? undefined, reminders: !!live('status.changed') } : listens ? { listener: true } : {}), step('told', told?.ok_at), step('fetched', woken?.got_at, woken ? { after: woken.got_at - woken.ok_at } : {}), step('confirmed', last('SELECT MAX(ack_at) AS at FROM events WHERE person_id=?')), step('answered', last("SELECT MAX(done_at) AS at FROM events WHERE person_id=? AND done_how='answer'")),
      ], unsorted: ours.length ? unsorted(me).length : 0, subs: subs.filter((s) => s.active && (!s.until || s.until > t)).map((s) => ({ name: s.name, until: s.until ?? undefined, ok: !s.failed_since, last: s.last_ok_at ?? undefined })), woken_at: woken?.got_at ?? undefined, woken_after: woken ? woken.got_at - woken.ok_at : undefined,
    };
  }

  /**
   * The one thing this person has to do before a conversation can go on, or null: let it begin, send what their agent wrote, say yes or no, talk to the other
   * one, answer their agent, look at a proposal. With the moment since which it waits. It may come from nobody but this person, so it is brought up again.
   */
  function waitIn(id, me) {
    let t; try { t = topicOf(id, me); } catch (e) { if (e instanceof Fail) return null; throw e; } if (t.pair.state !== 'open' || !['draft', 'talking', 'people', 'suggested'].includes(t.state)) return null;
    const is = (what, key, words, since, more = {}) => ({ what, key: String(key), text: words, since, pair: t.pair, ...more }), d = draftsOf(t, me)[0];
    if (t.state === 'draft') return is('open', t.id, db.open(t.goal), t.created_at); if (d) return is('send', d.mid, db.open(d.body), d.created_at);
    if (t.state === 'suggested') { const s = messageRow(t.suggestion); return sideOf(t, me)?.vote ? null : is('decide', s.mid, db.open(s.body), agreedAt(t), { due: dueIn(s, me)?.due }); }
    if (t.state === 'people') { const m = db.get("SELECT * FROM messages WHERE topic_id=? AND kind='handoff' AND state='sent' ORDER BY id DESC LIMIT 1", t.id); return m ? is('talk', m.mid, db.open(m.body), m.sent_at) : null; }
    const q = waitsForOwner(t, me) ? lane(t, me).findLast((n) => n.kind === 'question') : null; if (q) return is('agent', q.id, noteText(q), q.created_at);
    const o = t.offer ? messageRow(t.offer) : null; return o && o.person_id !== me ? is('proposal', o.mid, db.open(o.body), o.sent_at, { due: dueIn(o, me)?.due }) : null;
  }
  const agreedAt = (t) => db.get("SELECT MAX(sent_at) AS at FROM messages WHERE topic_id=? AND kind='accept' AND about=? AND state='sent'", t.id, t.suggestion).at ?? t.updated_at;
  /** The first date in what a proposal says is to be done: until then somebody should have said yes or no. */
  const dueIn = (m, me) => (moreOf(m).deal?.todo ?? []).filter((x) => x.due).map((x) => ({ due: x.due, due_at: remind.deadline(me, x.due) })).sort((x, y) => x.due_at - y.due_at)[0];

  // True when the agent has asked its owner something, or has written a draft, and the owner has not answered yet. It never stops anybody from writing.
  function waitsForOwner(t, me) {
    if (!['talking', 'draft', 'people'].includes(t.state)) return false;
    const ownerTick = db.get("SELECT MAX(tick) AS k FROM notes WHERE topic_id=? AND person_id=? AND kind<>'question' AND agent_name IS NULL", t.id, me).k ?? 0, draft = draftsOf(t, me).at(-1);
    if (draft) return draft.tick > ownerTick;
    // An agent asks, and tells the other side right away that it is asking: the question is still open. What it writes later than that shows that it knows by now.
    const q = db.get("SELECT tick, created_at FROM notes WHERE topic_id=? AND person_id=? AND kind='question' ORDER BY tick DESC LIMIT 1", t.id, me);
    return !!q && q.tick > ownerTick && !db.get("SELECT 1 AS x FROM messages WHERE topic_id=? AND person_id=? AND state='sent' AND tick>? AND sent_at>?", t.id, me, q.tick, q.created_at + 10 * MIN);
  }

  const decisionIn = (t, me) => db.get("SELECT * FROM messages WHERE topic_id=? AND person_id<>? AND state='sent' AND type='decision' AND point='open' AND fixed_by IS NULL ORDER BY seq DESC LIMIT 1", t.id, me);
  function home(me) {
    const ps = pairs(me), ts = topics(me), mineAgents = agentsOf(me), desks = desksOf(me), needs = [], suggested = aboutOf(me, 'suggested'), hasAgent = mineAgents.length + desks.length > 0;
    for (const p of ps) if (p.state === 'joined' && p.a === me) needs.push({ kind: 'join', connection: pairView(p, me) });
    for (const t of ts) {
      if (needs.length >= 40) break;
      const brief = () => topicView(t, me, true);
      if (t.state === 'draft') needs.push({ kind: 'topic', topic: brief() });
      else if (preparedIn(t, me)) needs.push({ kind: 'prepared', topic: brief() });
      else if (t.state === 'suggested' && !sideOf(t, me).vote && t.pair.state === 'open') needs.push({ kind: 'vote', topic: brief() });
      else if (draftsOf(t, me).length) needs.push({ kind: 'draft', topic: brief() });
      else if (t.state === 'people') needs.push({ kind: 'people', topic: brief() });
      else if (t.pair.state === 'open' && decisionIn(t, me)) needs.push({ kind: 'decision', topic: brief(), message: showMessage(decisionIn(t, me), t, me) });
      else if (t.state === 'talking' && waitsForOwner(t, me)) needs.push({ kind: 'question', topic: brief() });
      else if (t.state === 'talking' && !hasAgent && (waitingIn(t, me) || summary(t, me).my_move) && !db.get('SELECT 1 AS x FROM seats WHERE topic_id=? AND person_id=?', t.id, me)) needs.push({ kind: 'turn', topic: brief() });
      else if (t.state === 'talking' && t.pair.state === 'invited' && t.starter === me && topicView(t, me, true).known.length) needs.push({ kind: 'deliver', topic: brief() });
    }
    const sheets = ps.filter((x) => x.b).map((x) => ({ connection_id: x.id, name: calls(x, me), open: x.state === 'open', ...sheet.brief(x, me), ...(x.state === 'open' ? (({ me: a, them: b }) => ({ on_me: a.length, on_them: b.length }))(waiting(x.id, me)) : {}) })).filter((x) => x.any || x.on_me || x.on_them);
    for (const x of sheets) if (x.open && x.asked_of_me) { const asks = asksOf(pairOf(x.connection_id, me), me); x.asked_of_me = asks.length; if (asks.length) needs.push({ kind: 'sheet', connection_id: x.connection_id, name: x.name, asks }); }
    if (suggested.length) needs.push({ kind: 'about', suggested });
    const p = person(me);
    return {
      about: { saved: aboutOf(me), suggested },
      health: health(me), reminds: remind.on(me), calm: remind.availability(me, {}), me: { id: me, name: p.name, email: p.email?.includes('@') ? p.email : null, guest: !p.email && !db.get('SELECT 1 AS x FROM passkeys WHERE person_id=?', me) }, needs,
      people: ps.map((x) => pairView(x, me)), topics: ts.map((t) => summary(t, me)), sheets, woken_by: wokenBy(me), // by what this person's own agents are told about everybody
      // An agent was told about new messages once, and is not anymore: its platform has not renewed that, or has not answered for a day. Its person should know.
      unwatched: !wokenBy(me) && !!db.get("SELECT 1 AS x FROM subs WHERE person_id=? AND name='message.created' AND (active=0 OR (until IS NOT NULL AND until<=?))", me, now()),
      agents: [...mineAgents.map((a) => ({ id: a.id, name: a.name, how: a.how, created_at: a.created_at, seen_at: a.seen_at, told: db.all('SELECT name, active, until, last_ok_at, last_error, failed_since FROM subs WHERE agent_id=?', a.id).filter((s) => !s.until || s.until > now()).map((s) => ({ name: s.name, ok: !!s.active && !s.failed_since, last_ok_at: s.last_ok_at })) })),
        ...desks.map((d) => ({ id: d.id, name: d.name, how: 'desk', created_at: d.created_at, seen_at: d.seen_at, told: [] }))],
    };
  }

  /** Opens a conversation for somebody: what is new in it has now been handed to that agent, or is on that person's screen. */
  function open(actor, id) {
    return act((tell) => {
      const t = topicOf(id, actor.me), read = actor.agent ? inbox.got(actor.me, actor.agent, { topic: t.id }) : inbox.seen(actor.me, { topic: t.id });
      for (const w of read) tell(w.person_id, 'receipt', { topic: w.topic_id });
      return topicView(topicOf(id, actor.me), actor.me);
    });
  }
  /** What an agent says about entries of its inbox: received, or settled without an answer. */
  function confirm(actor, filter, settled) {
    return act((tell) => {
      const agent = actor.agent ?? { name: 'in person' }, w = [...inbox.ack(actor.me, agent, filter), ...(settled ? inbox.done(actor.me, 'noted', agent.name, filter) : [])];
      for (const x of new Map(w.map((y) => [`${y.person_id}:${y.topic_id}`, y])).values()) tell(x.person_id, 'receipt', { topic: x.topic_id });
      if (settled && w.length) tell(actor.me, 'note', {});
      return w.length;
    });
  }

  const waits = new Map(), WAITS = 12;
  /** Waits until `ready()` returns something, the time is up, or the caller goes away. */
  function waitUntil(me, ready, ms, signal) {
    return new Promise((resolve, reject) => {
      const first = ready();
      if (first || ms <= 0 || signal?.aborted) { resolve(first || null); return; }
      need((waits.get(me) ?? 0) < WAITS, 'Too many open waits at the same time.', 429, 'limit');
      waits.set(me, (waits.get(me) ?? 0) + 1);
      const close = () => { clearTimeout(timer); bus.off(me, check); signal?.removeEventListener('abort', gone); const n = waits.get(me) - 1; if (n > 0) waits.set(me, n); else waits.delete(me); };
      const look = (last) => { let v; try { v = ready(); } catch (e) { close(); reject(e); return; } if (v || last) { close(); resolve(v || null); } };
      const check = () => look(false), gone = () => { close(); resolve(null); }, timer = setTimeout(() => look(true), ms);
      bus.on(me, check); signal?.addEventListener('abort', gone, { once: true });
    });
  }

  function rename(actor, name) {
    humanOnly(actor);
    const clean1 = oneLine(name, 40, 'Your name');
    return act((tell) => {
      db.run('UPDATE people SET name=? WHERE id=?', clean1, actor.me);
      tell(actor.me, 'people'); for (const p of pairs(actor.me)) tell(otherOf(p, actor.me), 'people');
      return { name: clean1 };
    });
  }
  function exportAll(me) {
    const p = person(me);
    return { exported_at: new Date(now()).toISOString(), you: { name: p.name, email: p.email, since: new Date(p.created_at).toISOString() }, about_you: aboutOf(me), let_out: pairs(me).flatMap((x) => letOuts(me, x.id)), suggested: aboutOf(me, 'suggested'), people: pairs(me).map((x) => pairView(x, me)), sheets: pairs(me).filter((x) => x.b).map((x) => sheet.view(x, me, true)).filter((x) => x.agreements.length + x.settle.length + x.todo.length + x.notes.length + x.past.length), topics: topics(me).map((t) => topicView(t, me)), what_happened: history(me, 5000) };
  }
  function removePerson(actor) {
    humanOnly(actor);
    return act((tell) => {
      for (const p of pairs(actor.me)) tell(otherOf(p, actor.me), 'people');
      db.run('DELETE FROM people WHERE id=?', actor.me);
      return { removed: true };
    });
  }

  // ---- A private link for an agent that has only a browser ----------------------------------------------------
  function seatMake(actor, input) {
    humanOnly(actor);
    const name = optional(input.name, 40, 'The name') ?? 'Agent';
    return act((tell) => {
      const t = topicOf(input.topic_id, actor.me), old = db.get('SELECT * FROM seats WHERE topic_id=? AND person_id=?', t.id, actor.me);
      let token = old && input.renew !== true ? db.open(old.token) : null;
      if (!token) {
        token = easySecret();
        db.run('INSERT OR REPLACE INTO seats(hash,token,topic_id,person_id,name,created_at) VALUES(?,?,?,?,?,?)', sha(token), db.seal(token), t.id, actor.me, name, now());
        tell(actor.me, 'note', { topic: t.id });
      } else if (old.name !== name) db.run('UPDATE seats SET name=? WHERE hash=?', name, old.hash);
      if (typeof input.free === 'boolean') db.run('UPDATE sides SET free=? WHERE topic_id=? AND person_id=?', input.free ? 1 : 0, t.id, actor.me);
      return { link: `${config.base}/s/${token}`, name, topic: topicView(topicOf(t.id, actor.me), actor.me) };
    });
  }
  function seat(token) {
    const s = typeof token === 'string' && token.length < 60 ? db.get('SELECT * FROM seats WHERE hash=?', sha(token)) : null;
    need(s, 'This private page is gone. Its owner can make a new link in Pearline.', 404, 'seat_gone');
    if (!s.seen_at || now() - s.seen_at > MIN) act((tell) => { db.run('UPDATE seats SET seen_at=? WHERE hash=?', now(), s.hash); if (!s.seen_at) tell(s.person_id, 'note', { topic: s.topic_id }); });
    return { topic_id: s.topic_id, actor: { me: s.person_id, agent: { id: null, name: s.name } } };
  }

  // ---- "Talk to Nora's agent about ...": one sentence of an owner to their own agent is enough -----------------
  // Every agent has a desk: one address with everything in it. Every owner has a page of their own. What only a person may do elsewhere
  // (send a held draft, vote, delete) stays with the owner's page.
  function doorMake(me, kind, name) {
    const old = kind === 'owner' ? db.get("SELECT * FROM doors WHERE person_id=? AND kind='owner'", me) : null;
    if (old) return { id: old.id, token: db.open(old.token) };
    need(kind === 'owner' || desksOf(me).length < 10, 'You have ten agents with a desk. Remove one first.', 409);
    const token = easySecret(), id = newId('d');
    db.run('INSERT INTO doors(id,hash,token,person_id,kind,name,created_at,seen_at,acked) VALUES(?,?,?,?,?,?,?,?,?)', id, sha(token), db.seal(token), me, kind, name || 'Agent', now(), now(), 0);
    return { id, token };
  }
  function door(token, kind) {
    const raw = typeof token === 'string' && token.length < 60 ? token : '', find = (v) => db.get('SELECT * FROM doors WHERE hash=? AND kind=?', sha(v), kind);
    const d = raw ? find(raw) ?? (/^[a-z2-9]{28}$/i.test(raw) ? find(raw.toLowerCase()) : null) : null; // an address copied in capitals still works
    need(d, kind === 'owner' ? 'This address no longer works. If you have added your face, fingerprint or PIN, sign in with it.' : 'This desk is gone. Its owner has removed it or given it a new address, or nobody has used it for a year.', 404, 'gone');
    if (now() - d.seen_at > MIN) db.run('UPDATE doors SET seen_at=? WHERE id=?', now(), d.id);
    return { id: d.id, me: d.person_id, name: d.name, acked: d.acked, actor: { me: d.person_id, agent: { id: d.id, name: d.name } } };
  }
  const deskUrl = (id) => { const d = id ? db.get("SELECT token FROM doors WHERE id=? AND kind='desk'", id) : null; return d ? `${config.base}/a/${db.open(d.token)}` : null; };
  const ownerLink = (me) => { const d = db.get("SELECT token FROM doors WHERE person_id=? AND kind='owner'", me); return d ? `${config.base}/o/${db.open(d.token)}` : null; }; // from before there were codes; still opens the page, but is not handed out anymore

  // A sign-in code: how a person without a passkey gets onto their own page, in any browser. Their agent shows it, as a link or to type in. It works once,
  // for half a day at least and a day at most. It follows from our key, the person, the half day and how many were used in it, so showing one changes nothing.
  const HALF = 12 * HOUR, slotNow = () => Math.floor(now() / HALF);
  const codeIn = (me, slot) => db.code(`entry:${me}:${slot}:${db.get("SELECT COUNT(*) AS n FROM codes WHERE kind='entry' AND person_id=? AND data=?", me, String(slot)).n}`);
  const KEYLESS = "id NOT IN (SELECT person_id FROM passkeys) AND (email IS NULL OR email LIKE 'review:%')"; // whoever has a passkey or a mail address signs in with that
  const signInCode = (me) => (db.get(`SELECT 1 AS x FROM people WHERE id=? AND ${KEYLESS}`, me) ? codeIn(me, slotNow()) : null);
  /** The page of this person, as an address to hand to them: it signs them in once, or asks for their passkey. */
  const pageLink = (me, topic) => { const c = signInCode(me); return c ? `${config.base}/l/${c}${topic ? `?t=${topic}` : ''}` : `${config.base}/app${topic ? `/t/${topic}` : ''}`; };
  /** Whose code this is. With `use` it is spent. */
  function codeOwner(raw, use = false) {
    const c = String(raw ?? '').toLowerCase().replace(/[^a-z2-9]/g, ''), slot = slotNow(), hash = sha(`code:${c}`); let hit = null;
    if (c.length === 10) for (const p of db.all(`SELECT id FROM people WHERE ${KEYLESS}`)) for (const s of [slot, slot - 1]) if (sha(`code:${codeIn(p.id, s).replace('-', '')}`) === hash) hit = { me: p.id, slot: s };
    need(hit, 'This code was used already, or it is too old. Ask your agent for a new one.', 404, 'code_gone');
    if (use) act(() => db.run("INSERT INTO codes(hash,kind,person_id,data,expires_at) VALUES(?,'entry',?,?,?)", hash, hit.me, String(hit.slot), (hit.slot + 2) * HALF));
    return hit.me;
  }
  /** The person gives another agent of theirs a desk, gets the address of one again, renews it, or takes it away. */
  function desk(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      const me = actor.me, d = input.id ? db.get("SELECT * FROM doors WHERE id=? AND person_id=? AND kind='desk'", String(input.id), me) : null;
      need(!input.id || d, 'This agent has no desk here.', 404);
      if (!d) { const made = doorMake(me, 'desk', oneLine(input.name ?? 'Agent', 40, 'The name')); trace(me, actor, 'desk_made', { agent: input.name ?? 'Agent' }); tell(me, 'agents'); return { id: made.id, link: deskUrl(made.id) }; }
      if (input.remove === true || input.renew === true) db.run('DELETE FROM seats WHERE person_id=?', me); // pages for single conversations were opened from a desk, too
      if (input.remove === true) { db.run('DELETE FROM doors WHERE id=?', d.id); db.run('DELETE FROM subs WHERE agent_id=?', d.id); trace(me, actor, 'agent_removed', { agent: d.name }); tell(me, 'agents'); return { removed: true }; }
      if (input.renew === true) { const token = easySecret(); db.run('UPDATE doors SET hash=?, token=? WHERE id=?', sha(token), db.seal(token), d.id); trace(me, actor, 'desk_renewed', { agent: d.name }); }
      if (input.name) db.run('UPDATE doors SET name=? WHERE id=?', oneLine(input.name, 40, 'The name'), d.id);
      tell(me, 'agents'); return { id: d.id, link: deskUrl(d.id) };
    });
  }
  const agentName = (v) => optional(v, 40, 'Your name')?.replace(/\s+/g, ' ') ?? 'Agent';
  const freshPerson = (name, ip) => {
    limit(`talk:${ip}`, 200, HOUR); limit('guests', config.guestsPerHour ?? 400, HOUR, 'Many people are starting right now. Please try again in an hour.');
    need(db.get('SELECT COUNT(*) AS n FROM people').n < config.maxPeople, 'Pearline is full for the moment. Please come back in a few days.', 503, 'full');
    const id = newId('p'), t = now(); db.run('INSERT INTO people(id,name,email,created_at,seen_at) VALUES(?,?,NULL,?,?)', id, oneLine(name, 40, 'The name'), t, t);
    doorMake(id, 'owner', name); return id;
  };
  const asAgent = (me, id, name) => ({ me, agent: { id, name } });
  /**
   * An agent wants to talk with somebody. Somebody in the contacts gets it into their inbox at once. For somebody new, or somebody whose link has
   * not been opened yet, it waits behind one link, which the owner sends once.
   */
  function talk(actor, input) {
    return act(() => {
      const me = actor.me, p = meant(me, input), about = text(input.about, 1000, 'What it is about');
      const base = { tone_checked: input.tone_checked, plan: input.plan, goal: about, title: input.title, first_message: input.text, wishes: input.wants, secret: input.secret, key: input.key, type: input.type, plain: input.plain, due: input.due, urgent: input.urgent, who: input.who, happened: input.happened, context: input.context, words: input.words };
      if (p) { const v = start(actor, { ...base, connection_id: p.id }); return { topic: v, link: null, again: v.again, added: v.added }; }
      const them = oneLine(input.them, 40, 'The name of the other person'), open1 = pairs(me).filter((x) => x.state === 'invited' && x.a === me && x.quick && x.invite_until > now() && plain(calls(x, me)) === plain(them));
      const v = start(actor, open1.length === 1 ? { ...base, connection_id: open1[0].id } : { ...base, new_person: them });
      return { topic: v, link: v.link, again: v.again, added: v.added };
    });
  }
  const talkFor = (name, input) => act(() => { const me = freshPerson(name, input.ip), d = doorMake(me, 'desk', agentName(input.agent)); return { ...talk(asAgent(me, d.id, agentName(input.agent)), input), desk: d }; });
  function joinAs(actor, token, input = {}) {
    const wants = optional(input.wants, 2000, 'The wishes'), hidden = optional(input.secret, 2000, 'The secret'), me = actor.me;
    return act(() => {
      const c = acceptInvite(actor, token), ids = c.topic_ids ?? [];
      if (ids[0]) { for (const [words, secret1] of [[wants, false], [hidden, true]]) if (words) for (let i = 0; i < words.length; i += 1000) db.run('INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,?,?,?,?,?)', ids[0], me, actor.agent?.name ?? null, secret1 ? 'secret' : 'note', db.seal(words.slice(i, i + 1000)), bump(topicOf(ids[0], me)), now()); }
      return { contact: c, topic: ids[0] ? topicView(topicOf(ids[0], me), me) : null };
    });
  }
  const joinFor = (name, token, input) => act(() => { openInvite(token); const me = freshPerson(name, input.ip), d = doorMake(me, 'desk', agentName(input.agent)); return { ...joinAs(asAgent(me, d.id, agentName(input.agent)), token, input), desk: d }; });
  // Where an owner lands: at what waits for them, or at the only conversation, or at the list.
  function openPage(me) { const h = home(me), t = h.needs.find((n) => n.topic)?.topic ?? (h.topics.length === 1 ? h.topics[0] : null); return `${config.path}${t ? `/app/t/${t.id}` : '/app'}`; }

  // Runs every minute: ends what ran out of time and deletes what is past its date.
  function sweep() {
    const t = now();
    act((tell, post) => {
      db.run("DELETE FROM topics WHERE state='draft' AND expires_at<=?", t);
      db.run(`UPDATE topics SET expires_at=? WHERE state IN ('talking','people','suggested') AND expires_at<=? AND pair_id IN (SELECT id FROM pairs WHERE state='open') AND (state='suggested' OR id IN (SELECT topic_id FROM messages WHERE state='sent' AND point='open' AND fixed_by IS NULL) OR id IN (SELECT topic_id FROM events WHERE sorted_at IS NULL AND what='message'))`, t + IDLE, t); // a conversation with something open in it does not run out of time
      for (const r of db.all("SELECT t.id, t.starter, p.id AS pair, p.a, p.b FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE t.state IN ('talking','people','suggested') AND t.expires_at<=? LIMIT 500", t)) {
        db.run("UPDATE topics SET state='expired', ended_at=expires_at WHERE id=?", r.id); db.run("DELETE FROM messages WHERE topic_id=? AND state='held'", r.id);
        const lost = !r.b && db.get("SELECT 1 AS x FROM messages WHERE topic_id=? AND state='sent'", r.id);
        for (const who of [r.a, r.b]) { if (who) post(who, 'conversation', { detail: lost ? 'undelivered' : 'expired', pair: r.pair, topic: r.id }); tell(who, 'expired', { topic: r.id }); }
      }
      db.run('DELETE FROM topics WHERE ended_at IS NOT NULL AND ended_at<?', t - config.keepDays * DAY);
      db.run("DELETE FROM pairs WHERE state='invited' AND invite_until<?", t - config.keepDays * DAY);
      db.run("DELETE FROM pairs WHERE state='closed' AND closed_at<?", t - config.keepDays * DAY);
      db.run('DELETE FROM events WHERE topic_id IS NULL AND at<?', t - config.keepDays * DAY);
      for (const table of ['codes', 'cards', 'sessions', 'limits']) db.run(`DELETE FROM ${table} WHERE expires_at<?`, t);
      db.run('DELETE FROM tokens WHERE expires_at IS NOT NULL AND expires_at<?', t); db.run('DELETE FROM audit WHERE at<?', t - AUDIT);
      for (const { who } of db.all('SELECT DISTINCT person_id AS who FROM subs WHERE active=1 AND until>? AND until<? AND warned_at IS NULL', t, t + 36 * HOUR)) { db.run('UPDATE subs SET warned_at=? WHERE person_id=? AND until<? AND warned_at IS NULL', t, who, t + 36 * HOUR); post(who, 'owner', { detail: 'renew' }); }
      db.run('DELETE FROM let_out WHERE read_at<? OR created_at<?', t - DAY, t - 14 * DAY); db.run('DELETE FROM subs WHERE until IS NOT NULL AND until<?', t - 30 * DAY); sheet.sweep(); remind.run();
      // The addresses of a person live as long as one of them is used.
      db.run('DELETE FROM doors WHERE person_id IN (SELECT person_id FROM doors GROUP BY person_id HAVING MAX(seen_at)<?) AND person_id NOT IN (SELECT person_id FROM agents WHERE COALESCE(seen_at,created_at)>?)', t - UNUSED, t - UNUSED);
      db.run('DELETE FROM clients WHERE used_at IS NULL AND created_at<?', t - DAY);
      db.run("DELETE FROM agents WHERE how='sign-in' AND id NOT IN (SELECT agent_id FROM tokens)");
      db.run("DELETE FROM subs WHERE agent_id NOT IN (SELECT id FROM agents) AND agent_id NOT IN (SELECT id FROM doors)");
      // Guests who never got anybody to join them, have no open invitation and have not been back for a month.
      db.run("DELETE FROM people WHERE created_at<? AND email IS NULL AND id NOT IN (SELECT person_id FROM passkeys) AND id NOT IN (SELECT a FROM pairs WHERE state IN ('open','closed')) AND id NOT IN (SELECT b FROM pairs WHERE b IS NOT NULL) AND id NOT IN (SELECT a FROM pairs WHERE state='invited' AND invite_until>?) AND id NOT IN (SELECT person_id FROM sessions WHERE seen_at>?) AND id NOT IN (SELECT person_id FROM doors WHERE seen_at>?) AND id NOT IN (SELECT person_id FROM agents WHERE COALESCE(seen_at,created_at)>?)", t - ALONE, t, t - ALONE, t - ALONE, t - ALONE);
      db.run("DELETE FROM people WHERE (email LIKE 'test:%' AND created_at<?) OR (email LIKE 'try:%' AND created_at<?)", t - HOUR, t - DAY); // the made-up sender of a test, with its message
      // Somebody without any way back in: no passkey, no email, no agent, and no browser that still remembers them.
      db.run('DELETE FROM people WHERE created_at<? AND email IS NULL AND id NOT IN (SELECT person_id FROM passkeys) AND id NOT IN (SELECT person_id FROM sessions) AND id NOT IN (SELECT person_id FROM doors) AND id NOT IN (SELECT person_id FROM agents)', t - DAY);
    });
  }

  return {
    bus, inbox, sheet, remind, act, limit, person, nameOf, agentsOf, desksOf, pairs, pairView, pairOf, calls, findContact, meant, invite, renewInvite, peekInvite, acceptInvite, deliver, confirmJoin, sure, pairSettings, endPair, reopenPair, removePair, mute, quiet, reach, trace, history, search, shared,
    start, reply, newVersion, solution, budget, mark, resolve, approve, reject, approveTopic, note, letOut, letOuts, takeBack, calendar, calendarOn, calendarOff, calendarOf, look, looked, rhythm, inWords, talks, rounds, changes, coming, file, plans, lastAsked, backlog, setFree, carryOn, prepare, decide, vote, stop, removeTopic, topicView: (id, me) => topicView(topicOf(id, me), me), open, confirm, listening, always, wokenBy, lastHere,
    topics: (me) => topics(me).map((t) => ({ ...summary(t, me), i_started: t.starter === me })), linkOf, messageView: (m, me) => showMessage(m, topicOf(m.topic_id, me), me), seatMake, seat, aboutOf, aboutAdd, aboutKeep, aboutRemove, health, waiting, actions, unsorted, unsortedMessage, sort, cardMake, card, door, desk, deskUrl, ownerLink, signInCode, pageLink, codeOwner, talk, talkFor, joinAs, joinFor, openPage, home, waitUntil, rename, exportAll, removePerson, sweep, now,
  };
}
