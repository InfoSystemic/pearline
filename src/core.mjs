// The rules of Pearline. Who may see what, whose move it is, and what needs a person.
//
// An "actor" is { me, agent }. `agent` is null when a signed-in person acts in the browser, and { id, name } when
// one of their connected agents acts. Several things are for people only: sending a held draft, giving an agent
// free rein, confirming who joined, voting on a suggestion, and deleting.
import { EventEmitter } from 'node:events';
import { newId, secret, sha } from './db.mjs';
import { privateHits } from './guard.mjs';

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

export class Fail extends Error {
  constructor(message, status = 400, code = 'bad_request') { super(message); this.status = status; this.code = code; }
}
export const need = (ok, message, status, code) => { if (!ok) throw new Fail(message, status, code); };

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
const whole = (value, low, high, fallback) => {
  if (value === undefined || value === null) return fallback;
  need(Number.isInteger(value) && value >= low && value <= high, `Choose a number from ${low} to ${high}.`);
  return value;
};

const A = 'amber brave calm clever cozy crisp dapper early fancy gentle golden happy honest jolly kind lively lucky mellow merry mighty misty noble proud quick quiet rosy royal rustic sandy shiny silver snowy spicy steady sunny sweet swift tidy tiny velvet warm wild windy wise witty young zesty zippy'.split(' ');
const B = 'acorn anchor apple badger basket beacon bridge button candle canyon castle cherry clover comet copper coral cricket dolphin falcon feather fiddle garden ginger harbor hazel island jacket juniper kettle ladder lantern lemon maple marble meadow mitten nutmeg orchard otter paddle pebble pepper piano pocket rabbit ribbon river saddle sparrow teapot thimble tulip violin walnut willow'.split(' ');
// A topic without a title gets the start of its goal.
const shortTitle = (goal) => { const one = goal.split(/[\n.!?]/)[0].trim() || goal; return one.length <= 60 ? one : `${one.slice(0, 58).replace(/\s+\S*$/, '')}…`; };
export const checkWords = (id) => { const h = Buffer.from(sha('words:' + id), 'hex'); return `${A[h.readUInt16BE(0) % A.length]} ${B[h.readUInt16BE(2) % B.length]}`; };

const NOBODY = '?'; // the other side of a topic whose link has not been opened yet
const OPEN = ['talking', 'people', 'full', 'suggested', 'draft'];
const CLOSED_TEXT = {
  draft: 'This topic has not started. Its owner has to approve it first.',
  people: 'The agents handed this to their people. A person has to let them continue.',
  full: 'All messages are used. A person can give the agents more.',
  suggested: 'There is a suggestion. The two people decide now.',
  decided: 'Both people said yes. This topic is finished.',
  declined: 'This topic ended without a deal.',
  stopped: 'This topic was stopped.',
  expired: 'This topic ran out of time.',
};

export function makeCore({ db, config, now = Date.now }) {
  const bus = new EventEmitter();
  bus.setMaxListeners(0);

  // News leaves only after the change is safely stored.
  const act = (fn) => {
    const news = [];
    const result = db.tx(() => fn((person, what, info = {}) => { if (person) news.push({ person, what, ...info }); }));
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
    need(typeof id === 'string' && id.length < 40, 'Unknown connection.', 404, 'not_found');
    const p = db.get('SELECT * FROM pairs WHERE id=? AND (a=? OR b=?)', id, me, me);
    need(p, 'Unknown connection.', 404, 'not_found');
    return p;
  }
  const otherOf = (p, me) => (p.a === me ? p.b : p.a);
  const otherName = (p, me) => (p.b ? nameOf(otherOf(p, me)) : p.invite_name);
  const defaults = (p, me) => (p.a === me ? { free: !!p.a_free, starts: !!p.a_starts } : { free: !!p.b_free, starts: !!p.b_starts });

  function pairView(p, me) {
    const mine = p.a === me, other = otherOf(p, me), d = defaults(p, me);
    return {
      id: p.id, state: p.state, i_invited: mine,
      name: otherName(p, me), quick: !!p.quick,
      invited_as: mine ? p.invite_name : undefined,
      words: p.state === 'joined' || (p.quick && p.state === 'open') ? checkWords(p.id) : undefined, opened_at: p.opened_at,
      invite_until: p.state === 'invited' ? p.invite_until : undefined,
      has_agent: p.state === 'open' ? agentsOf(other).length > 0 : undefined,
      free: d.free, starts: d.starts, created_at: p.created_at,
    };
  }

  const inviteLink = (token) => `${config.base}/i/${token}`;

  function invite(actor, input) {
    const me = actor.me, name = oneLine(input.name, 40, 'The name');
    return act((tell) => {
      limit(`invite:${me}`, 30, DAY, 'That is enough invitations for today.');
      const waiting = db.get("SELECT COUNT(*) AS n FROM pairs WHERE a=? AND state='invited'", me).n;
      need(waiting < 20, 'You have 20 open invitations. Cancel one first.');
      const token = secret(18), t = now(), id = newId('c');
      db.run("INSERT INTO pairs(id,a,state,invite_hash,invite_name,invite_until,created_at) VALUES(?,?,'invited',?,?,?,?)", id, me, sha(token), name, t + 7 * DAY, t);
      tell(me, 'people');
      return { connection: pairView(pairOf(id, me), me), link: inviteLink(token), until: t + 7 * DAY };
    });
  }

  function renewInvite(actor, id) {
    humanOnly(actor);
    return act(() => {
      const p = pairOf(id, actor.me);
      need(p.a === actor.me && p.state === 'invited', 'This invitation was already used.', 409);
      limit(`invite:${actor.me}`, 30, DAY, 'That is enough invitations for today.');
      const token = secret(18), until = now() + 7 * DAY;
      db.run('UPDATE pairs SET invite_hash=?, invite_box=?, invite_until=? WHERE id=?', sha(token), db.seal(token), until, p.id);
      return { link: inviteLink(token), until };
    });
  }

  function openInvite(token) {
    const p = typeof token === 'string' && token.length < 60
      ? db.get("SELECT * FROM pairs WHERE invite_hash=? AND state='invited' AND invite_until>?", sha(token), now()) : null;
    need(p, 'This invitation was already used, or it is older than seven days. Ask for a new link.', 404, 'invite_gone');
    return p;
  }
  function peekInvite(token) {
    const p = openInvite(token), t = p.quick ? db.get('SELECT title,goal FROM topics WHERE pair_id=? ORDER BY created_at LIMIT 1', p.id) : null;
    return { from: nameOf(p.a), for: p.invite_name, until: p.invite_until, topic: t ? { title: db.open(t.title), goal: db.open(t.goal) } : null };
  }
  function acceptInvite(actor, token) {
    humanOnly(actor);
    const me = actor.me;
    return act((tell) => {
      const p = openInvite(token);
      need(p.a !== me, 'This is your own invitation. Send the link to the other person.', 409, 'own_invite');
      const already = db.get("SELECT * FROM pairs WHERE state IN ('joined','open') AND ((a=? AND b=?) OR (a=? AND b=?))", p.a, me, me, p.a);
      if (already && !p.quick) { db.run('DELETE FROM pairs WHERE id=?', p.id); return pairView(already, me); }
      if (p.quick) {
        // The link was made for one topic and one person, and it works once. The topic can start at once; the person
        // who sent it sees who came and can end it with one tap.
        const into = already?.state === 'open' ? already.id : p.id, free = already ? defaults(already, me).free : false;
        const mine = db.all('SELECT id FROM topics WHERE pair_id=?', p.id);
        for (const t of mine) {
          db.run('INSERT INTO sides(topic_id,person_id,free) VALUES(?,?,?)', t.id, me, free ? 1 : 0);
          db.run('UPDATE topics SET pair_id=?, turn=CASE WHEN turn=? THEN ? ELSE turn END, updated_at=?, expires_at=MAX(expires_at,?) WHERE id=?', into, NOBODY, me, now(), now() + 2 * DAY, t.id);
        }
        if (into === p.id) db.run("UPDATE pairs SET b=?, state='open', opened_at=?, invite_hash=NULL, invite_box=NULL WHERE id=?", me, now(), p.id);
        else db.run('DELETE FROM pairs WHERE id=?', p.id);
        tell(p.a, 'opened', { topic: mine[0]?.id, who: nameOf(me) }); tell(me, 'people');
        return { ...pairView(pairOf(into, me), me), topic_id: mine[0]?.id };
      }
      db.run("UPDATE pairs SET b=?, state='joined', invite_hash=NULL, invite_box=NULL WHERE id=?", me, p.id);
      tell(p.a, 'joined', { pair: p.id, who: nameOf(me) }); tell(me, 'people');
      return pairView(pairOf(p.id, me), me);
    });
  }
  function confirmJoin(actor, id, yes) {
    humanOnly(actor);
    return act((tell) => {
      const p = pairOf(id, actor.me);
      need(p.a === actor.me && p.state === 'joined', 'Nothing to confirm here.', 409);
      if (yes === true) {
        db.run("UPDATE pairs SET state='open', opened_at=? WHERE id=?", now(), p.id);
        tell(p.b, 'confirmed', { pair: p.id, who: nameOf(p.a) }); tell(p.a, 'people');
        return pairView(pairOf(id, actor.me), actor.me);
      }
      db.run('DELETE FROM pairs WHERE id=?', p.id);
      tell(p.b, 'people'); tell(p.a, 'people');
      return { removed: true };
    });
  }
  function pairSettings(actor, id, input) {
    humanOnly(actor);
    return act((tell) => {
      const p = pairOf(id, actor.me), side = p.a === actor.me ? 'a' : 'b', d = defaults(p, actor.me);
      const free = typeof input.free === 'boolean' ? input.free : d.free, starts = typeof input.starts === 'boolean' ? input.starts : d.starts;
      db.run(`UPDATE pairs SET ${side}_free=?, ${side}_starts=? WHERE id=?`, free ? 1 : 0, starts ? 1 : 0, p.id);
      tell(actor.me, 'people');
      return pairView(pairOf(id, actor.me), actor.me);
    });
  }
  function removePair(actor, id) {
    humanOnly(actor);
    return act((tell) => {
      const p = pairOf(id, actor.me);
      db.run('DELETE FROM pairs WHERE id=?', p.id);
      tell(otherOf(p, actor.me), 'people'); tell(actor.me, 'people');
      return { removed: true };
    });
  }
  const pairs = (me) => db.all('SELECT * FROM pairs WHERE a=? OR b=? ORDER BY created_at DESC LIMIT 200', me, me);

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
    const token = secret(18), name = optional(input.name, 40, 'The name') ?? 'Agent';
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

  // ---- Topics ----------------------------------------------------------------------------------------------

  function topicOf(id, me) {
    need(typeof id === 'string' && id.length < 40, 'Unknown topic.', 404, 'not_found');
    const t = db.get('SELECT t.*, p.a AS pa, p.b AS pb, p.invite_name AS pname FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE t.id=? AND (p.a=? OR p.b=?)', id, me, me);
    need(t && (t.state !== 'draft' || t.starter === me), 'Unknown topic.', 404, 'not_found');
    if (t.state === 'draft' && t.expires_at <= now()) { db.run('DELETE FROM topics WHERE id=?', t.id); throw new Fail('Unknown topic.', 404, 'not_found'); }
    if (OPEN.includes(t.state) && t.expires_at <= now()) {
      db.run("UPDATE topics SET state='expired', turn=NULL, ended_at=expires_at WHERE id=?", t.id);
      db.run("DELETE FROM messages WHERE topic_id=? AND state='held'", t.id);
      t.state = 'expired'; t.turn = null; t.ended_at = t.expires_at;
    }
    t.other = (t.pa === me ? t.pb : t.pa) ?? NOBODY;
    t.otherName = t.other === NOBODY ? t.pname : nameOf(t.other);
    return t;
  }
  const agentHere = (t, who) => agentsOf(who).length > 0 || !!db.get('SELECT 1 AS x FROM seats WHERE topic_id=? AND person_id=? AND seen_at IS NOT NULL', t.id, who);
  const sideOf = (t, who) => db.get('SELECT * FROM sides WHERE topic_id=? AND person_id=?', t.id, who);
  const bump = (t) => { t.tick += 1; db.run('UPDATE topics SET tick=? WHERE id=?', t.tick, t.id); return t.tick; };
  // A mark that changes whenever something changes that this person can see, and only then.
  const markFor = (t, me) => {
    const sentTick = db.get("SELECT MAX(tick) AS k FROM messages WHERE topic_id=? AND (state='sent' OR person_id=?)", t.id, me).k ?? 0, noteTick = db.get('SELECT MAX(tick) AS k FROM notes WHERE topic_id=? AND person_id=?', t.id, me).k ?? 0;
    return db.mark(`${t.id}:${me}:${sentTick}:${noteTick}:${t.state}:${t.turn === me}:${t.used}:${t.max_messages}`);
  };
  const sentOf = (t) => db.all("SELECT * FROM messages WHERE topic_id=? AND state='sent' ORDER BY tick", t.id);
  const lastSent = (t) => db.get("SELECT * FROM messages WHERE topic_id=? AND state='sent' ORDER BY tick DESC LIMIT 1", t.id);
  const draftOf = (t, me) => db.get("SELECT * FROM messages WHERE topic_id=? AND person_id=? AND state='held'", t.id, me);
  const lane = (t, me) => db.all('SELECT * FROM notes WHERE topic_id=? AND person_id=? ORDER BY tick', t.id, me);
  const setState = (t, state, turn, ended = false) => {
    t.state = state; t.turn = turn;
    db.run('UPDATE topics SET state=?, turn=?, ended_at=?, updated_at=? WHERE id=?', state, turn, ended ? now() : null, now(), t.id);
  };
  const noteText = (n) => (n.kind === 'rejected' ? JSON.parse(db.open(n.body)).why || '' : db.open(n.body));

  // `agentId` is set for a connected agent. It can read all topics of its owner, so all their secrets count.
  function secretsOf(t, me, agentId) {
    const list = [...aboutOf(me).filter((x) => x.kind === 'secret').map((x) => x.text), ...(t ? lane(t, me).filter((n) => n.kind === 'secret').map(noteText) : [])];
    if (agentId) for (const r of db.all("SELECT body FROM notes WHERE person_id=? AND kind='secret' AND topic_id<>? ORDER BY id DESC LIMIT 200", me, t?.id ?? '')) list.push(db.open(r.body));
    let room = 60_000; return list.filter((s) => (room -= s.length) > 0);
  }
  function findHits(t, me, body, agentId) {
    // Only what this side has said itself counts as known. Otherwise the other side could list numbers until one fits.
    // The two names are no secret between the two, even when a secret is about the other person.
    const openTexts = [nameOf(me), t.other === NOBODY ? '' : nameOf(t.other), t.otherName, ...(t.starter === me ? [db.open(t.title), db.open(t.goal)] : []), ...sentOf(t).filter((m) => m.person_id === me).map((m) => db.open(m.body))];
    return privateHits(body, secretsOf(t, me, agentId), openTexts);
  }

  function addMessage(t, actor, kind, body, state, hits) {
    const tick = bump(t);
    if (state === 'sent') db.run('UPDATE topics SET updated_at=? WHERE id=?', now(), t.id);
    const r = db.run('INSERT INTO messages(topic_id,person_id,agent_name,kind,body,state,hits,tick,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      t.id, actor.me, actor.agent?.name ?? null, kind, db.seal(body), state, hits?.length ? db.seal(JSON.stringify(hits)) : null, tick, now());
    return db.get('SELECT * FROM messages WHERE id=?', r.lastInsertRowid);
  }

  // A message is on its way to the other side. Decide what happens next.
  function sent(t, m, tell) {
    const me = m.person_id, peer = t.other;
    if (m.kind === 'accept') {
      const proposal = db.get("SELECT * FROM messages WHERE topic_id=? AND state='sent' AND kind='proposal' ORDER BY tick DESC LIMIT 1", t.id);
      db.run('UPDATE topics SET suggestion=? WHERE id=?', proposal.id, t.id);
      db.run('UPDATE sides SET vote=NULL, voted_at=NULL WHERE topic_id=?', t.id);
      setState(t, 'suggested', null);
    } else if (m.kind === 'handoff') {
      setState(t, 'people', null);
    } else {
      t.used += 1;
      db.run('UPDATE topics SET used=? WHERE id=?', t.used, t.id);
      if (m.kind === 'message' && t.used >= t.max_messages) setState(t, 'full', null);
      else setState(t, 'talking', peer);
    }
    db.run('UPDATE topics SET expires_at=MAX(expires_at,?) WHERE id=?', now() + 2 * DAY, t.id);
    const what = t.state === 'talking' ? 'reply' : t.state;
    tell(peer, what, { topic: t.id, who: nameOf(me) });
    tell(me, t.state === 'talking' ? 'sent' : t.state, { topic: t.id, who: t.otherName });
  }

  const checkAccept = (t, me) => {
    const last = lastSent(t);
    need(last && last.kind === 'proposal' && last.person_id !== me, 'You can only accept a proposal the other side has just made. Send a proposal of your own instead.', 409, 'nothing_to_accept');
  };
  const checkRoom = (t, kind) => need(['accept', 'handoff'].includes(kind) || t.used < t.max_messages,
    'All messages are used. You can accept the last proposal, or hand it to the two people.', 409, 'no_messages_left');

  function start(actor, input) {
    const me = actor.me;
    const goal = text(input.goal, 1000, 'The goal'), title = input.title === undefined ? shortTitle(goal) : oneLine(input.title, 80, 'The title');
    const first = optional(input.first_message, 2000, 'The first message'), wishes = optional(input.wishes, 2000, 'The wishes'), hidden = optional(input.secret, 2000, 'The secret');
    const max = whole(input.max_messages, 4, 40, 24), days = whole(input.days, 1, 14, 7);
    return act((tell) => {
      let link = null, p;
      if (input.new_person !== undefined) {
        humanOnly(actor);
        const token = secret(18), pid = newId('c');
        limit(`invite:${me}`, 30, DAY, 'That is enough invitations for today.');
        db.run("INSERT INTO pairs(id,a,state,invite_hash,invite_box,invite_name,invite_until,quick,created_at) VALUES(?,?,'invited',?,?,?,?,1,?)", pid, me, sha(token), db.seal(token), oneLine(input.new_person, 40, 'The other person’s name'), now() + days * DAY, now());
        link = inviteLink(token); p = pairOf(pid, me);
      } else p = pairOf(input.connection_id, me);
      need(p.state === 'open' || link, p.state === 'joined' ? 'The connection still has to be confirmed.' : 'This person has not accepted the invitation yet.', 409, 'not_connected');
      limit(`topic:${me}`, 40, DAY, 'That is enough new topics for today.');
      const running = db.get(`SELECT COUNT(*) AS n FROM topics WHERE pair_id=? AND state IN ('talking','people','full','suggested','draft') AND expires_at>?`, p.id, now()).n;
      need(running < 20, 'There are 20 open topics with this person. Finish one first.');
      const mine = defaults(p, me), other = otherOf(p, me), t0 = now(), id = newId('t');
      const free = !actor.agent && typeof input.free === 'boolean' ? input.free : mine.free;
      const slips = actor.agent ? privateHits(`${title}\n${goal}`, secretsOf(null, me, actor.agent.id).concat(hidden ?? []), [nameOf(me), other ? nameOf(other) : '']) : [];
      const draft = !!actor.agent && (!mine.starts || slips.length > 0);
      db.run('INSERT INTO topics(id,pair_id,starter,title,goal,state,turn,max_messages,created_at,updated_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        id, p.id, me, db.seal(title), db.seal(goal), draft ? 'draft' : 'talking', me, max, t0, t0, t0 + days * DAY);
      db.run('INSERT INTO sides(topic_id,person_id,free) VALUES(?,?,?)', id, me, free ? 1 : 0);
      if (other) db.run('INSERT INTO sides(topic_id,person_id,free) VALUES(?,?,?)', id, other, defaults(p, other).free ? 1 : 0);
      const t = topicOf(id, me);
      for (const [kind, body] of [['note', wishes], ['secret', hidden]]) if (body) db.run('INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,?,?,?,?,?)', id, me, actor.agent?.name ?? null, kind, db.seal(body), bump(t), t0);
      if (first) {
        const hits = actor.agent ? findHits(t, me, first, actor.agent.id) : [];
        const goes = !draft && !hits.length && (!actor.agent || free);
        const m = addMessage(t, actor, 'message', first, goes ? 'sent' : 'held', hits);
        if (goes) sent(t, m, tell);
      }
      if (draft || draftOf(t, me)) tell(me, 'held', { topic: id });
      else { tell(me, 'topic', { topic: id }); if (!first) tell(other, 'topic', { topic: id, who: nameOf(me) }); }
      return { ...topicView(topicOf(id, me), me), ...(link ? { link } : {}) };
    });
  }

  function reply(actor, input) {
    const me = actor.me, kind = input.kind ?? 'message';
    need(['message', 'proposal', 'accept', 'handoff'].includes(kind), 'Unknown kind of reply.');
    const body = kind === 'accept' ? optional(input.text, 2000, 'The message') ?? 'That works for us.' : text(input.text, 2000, 'The message');
    return act((tell) => {
      const t = topicOf(input.topic_id, me);
      need(t.state === 'talking', CLOSED_TEXT[t.state] ?? 'This topic is closed.', 409, 'closed');
      need(t.turn === me, `It is ${t.otherName}’s move. Wait for their answer.`, 409, 'not_your_move');
      need(input.move === undefined || input.move === markFor(t, me), 'This topic has changed. Read it again, then answer.', 409, 'changed');
      if (kind === 'accept') checkAccept(t, me);
      checkRoom(t, kind);
      limit(`message:${me}`, 400, DAY, 'That is enough messages for today.');
      db.run("DELETE FROM messages WHERE topic_id=? AND person_id=? AND state='held'", t.id, me); // a newer draft replaces an older one
      let hits = [];
      if (actor.agent) {
        hits = findHits(t, me, body, actor.agent.id);
        if (!sideOf(t, me).free || hits.length) {
          const m = addMessage(t, actor, kind, body, 'held', hits);
          tell(me, 'held', { topic: t.id });
          return { held: true, hits, message_id: m.id, topic: topicView(topicOf(t.id, me), me) };
        }
      }
      sent(t, addMessage(t, actor, kind, body, 'sent'), tell);
      return { held: false, topic: topicView(topicOf(t.id, me), me) };
    });
  }

  function heldFor(actor, messageId) {
    humanOnly(actor);
    need(Number.isSafeInteger(messageId), 'Unknown draft.', 404);
    const m = db.get("SELECT * FROM messages WHERE id=? AND person_id=? AND state='held'", messageId, actor.me);
    need(m, 'Your agent changed this draft. Look at the new one.', 409, 'draft_gone');
    return m;
  }
  function approve(actor, input) {
    return act((tell) => {
      const m = heldFor(actor, input.message_id), t = topicOf(m.topic_id, actor.me);
      if (t.state === 'draft') setState(t, 'talking', actor.me);
      need(t.state === 'talking' && t.turn === actor.me, CLOSED_TEXT[t.state] ?? 'It is no longer your side’s move.', 409, 'closed');
      if (m.kind === 'accept') checkAccept(t, actor.me);
      checkRoom(t, m.kind);
      const before = db.open(m.body), after = optional(input.text, 2000, 'The message') ?? before;
      db.run("UPDATE messages SET state='sent', body=?, edited=?, hits=NULL, tick=?, created_at=? WHERE id=?", db.seal(after), after === before ? 0 : 1, bump(t), now(), m.id);
      if (input.free === true) db.run('UPDATE sides SET free=1 WHERE topic_id=? AND person_id=?', t.id, actor.me);
      sent(t, db.get('SELECT * FROM messages WHERE id=?', m.id), tell);
      return topicView(topicOf(t.id, actor.me), actor.me);
    });
  }
  function reject(actor, input) {
    const why = optional(input.why, 1000, 'The note');
    return act((tell) => {
      const m = heldFor(actor, input.message_id), t = topicOf(m.topic_id, actor.me);
      const draft = db.open(m.body);
      db.run('DELETE FROM messages WHERE id=?', m.id);
      db.run("INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,NULL,'rejected',?,?,?)", t.id, actor.me, db.seal(JSON.stringify({ draft, why })), bump(t), now());
      tell(actor.me, 'rejected', { topic: t.id });
      return topicView(topicOf(t.id, actor.me), actor.me);
    });
  }
  // A topic that an agent prepared: the person can start it as it is, change it, or throw it away.
  function approveTopic(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      const t = topicOf(input.topic_id, actor.me);
      need(t.state === 'draft', 'This topic has already started.', 409);
      const title = optional(input.title, 80, 'The title'), goal = optional(input.goal, 1000, 'The goal');
      if (title) db.run('UPDATE topics SET title=? WHERE id=?', db.seal(title.replace(/\s+/g, ' ')), t.id);
      if (goal) db.run('UPDATE topics SET goal=? WHERE id=?', db.seal(goal), t.id);
      if (typeof input.free === 'boolean') db.run('UPDATE sides SET free=? WHERE topic_id=? AND person_id=?', input.free ? 1 : 0, t.id, actor.me);
      setState(t, 'talking', actor.me);
      const m = draftOf(t, actor.me);
      if (m) {
        const before = db.open(m.body), after = optional(input.text, 2000, 'The message') ?? before;
        db.run("UPDATE messages SET state='sent', body=?, edited=?, hits=NULL, tick=?, created_at=? WHERE id=?", db.seal(after), after === before ? 0 : 1, bump(t), now(), m.id);
        sent(t, db.get('SELECT * FROM messages WHERE id=?', m.id), tell);
      } else { tell(actor.me, 'topic', { topic: t.id }); tell(t.other, 'topic', { topic: t.id, who: nameOf(actor.me) }); }
      return topicView(topicOf(t.id, actor.me), actor.me);
    });
  }

  function note(actor, input) {
    const body = text(input.text, 1000, actor.agent ? 'The question' : 'The note');
    return act((tell) => {
      const t = topicOf(input.topic_id, actor.me);
      need(OPEN.includes(t.state), CLOSED_TEXT[t.state], 409, 'closed');
      limit(`note:${actor.me}`, 300, DAY);
      need(db.get('SELECT COUNT(*) AS n FROM notes WHERE topic_id=? AND person_id=?', t.id, actor.me).n < 60, 'There are 60 notes on this topic already.', 409);
      db.run('INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,?,?,?,?,?)',
        t.id, actor.me, actor.agent?.name ?? null, actor.agent ? 'question' : input.secret === true ? 'secret' : 'note', db.seal(body), bump(t), now());
      if (!actor.agent && input.remember === true && body.length <= 300) aboutAdd(actor, { text: body.replace(/\s+/g, ' '), secret: input.secret === true });
      tell(actor.me, actor.agent ? 'question' : 'note', { topic: t.id });
      return topicView(topicOf(t.id, actor.me), actor.me);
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
  const makeRoom = (t) => {
    if (t.max_messages - t.used >= 4) return;
    need(t.used < 80, 'This topic has had 80 messages. End it here and start a new one.', 409, 'too_long');
    t.max_messages = t.used + 6;
    db.run('UPDATE topics SET max_messages=? WHERE id=?', t.max_messages, t.id);
  };
  function carryOn(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      const t = topicOf(input.topic_id, actor.me);
      const last = t.state === 'talking' && t.turn === actor.me && t.used >= t.max_messages; // a proposal took the last message, and it is not the right one yet
      need(last || ['people', 'full'].includes(t.state), 'The agents are not waiting for you here.', 409);
      makeRoom(t);
      setState(t, 'talking', actor.me); bump(t);
      tell(actor.me, 'continue', { topic: t.id }); tell(t.other, 'continue', { topic: t.id, who: nameOf(actor.me) });
      return topicView(topicOf(t.id, actor.me), actor.me);
    });
  }
  function vote(actor, input) {
    humanOnly(actor);
    need(['yes', 'no'].includes(input.vote), 'Say yes or no.');
    const why = optional(input.text, 1000, 'The reason');
    return act((tell) => {
      const me = actor.me, t = topicOf(input.topic_id, me);
      need(t.state === 'suggested', CLOSED_TEXT[t.state] ?? 'There is nothing to decide yet.', 409);
      need(input.suggestion_id === db.mark(`s:${t.suggestion}`), 'The suggestion has changed. Look at the new one, then decide.', 409, 'changed');
      if (input.vote === 'yes') {
        db.run("UPDATE sides SET vote='yes', voted_at=? WHERE topic_id=? AND person_id=?", now(), t.id, me);
        const done = sideOf(t, t.other)?.vote === 'yes';
        if (done) setState(t, 'decided', null, true);
        tell(me, done ? 'decided' : 'vote', { topic: t.id, who: t.otherName }); tell(t.other, done ? 'decided' : 'vote', { topic: t.id, who: nameOf(me) });
      } else if (input.stop === true) {
        db.run("UPDATE sides SET vote='no', voted_at=? WHERE topic_id=? AND person_id=?", now(), t.id, me);
        setState(t, 'declined', null, true);
        tell(me, 'declined', { topic: t.id }); tell(t.other, 'declined', { topic: t.id, who: nameOf(me) });
      } else {
        need(why, 'Say in a few words what should change.');
        const was = db.open(db.get('SELECT body FROM messages WHERE id=?', t.suggestion).body);
        db.run('UPDATE sides SET vote=NULL, voted_at=NULL WHERE topic_id=?', t.id);
        db.run('UPDATE topics SET suggestion=NULL WHERE id=?', t.id);
        makeRoom(t);
        if (agentHere(t, me)) {
          // Nobody has to say no to anybody: the reason goes to one's own agent, which asks for something better.
          setState(t, 'talking', me);
          db.run("INSERT INTO notes(topic_id,person_id,agent_name,kind,body,tick,created_at) VALUES(?,?,NULL,'rejected',?,?,?)", t.id, me, db.seal(JSON.stringify({ suggestion: was, why })), bump(t), now());
          tell(me, 'continue', { topic: t.id }); tell(t.other, 'looking', { topic: t.id });
        } else sent(t, addMessage(t, actor, 'message', why, 'sent'), tell);
      }
      return topicView(topicOf(t.id, me), me);
    });
  }
  function stop(actor, input) {
    return act((tell) => {
      const t = topicOf(input.topic_id, actor.me);
      need(OPEN.includes(t.state), 'This topic is already closed.', 409, 'closed');
      need(t.state !== 'draft' || !actor.agent, 'Your owner decides about a topic you prepared.', 403, 'owner_only');
      db.run("DELETE FROM messages WHERE topic_id=? AND state='held'", t.id);
      if (t.state === 'draft') { db.run('DELETE FROM topics WHERE id=?', t.id); tell(actor.me, 'people'); return { removed: true }; }
      setState(t, 'stopped', null, true);
      tell(actor.me, 'stopped', { topic: t.id }); tell(t.other, 'stopped', { topic: t.id, who: nameOf(actor.me) });
      return topicView(topicOf(t.id, actor.me), actor.me);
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

  function summary(t, me) {
    const d = t.state === 'talking' || t.state === 'draft' ? draftOf(t, me) : null;
    return {
      id: t.id, connection_id: t.pair_id, with: t.otherName, joined: t.other !== NOBODY, title: db.open(t.title), state: t.state, move: markFor(t, me),
      my_move: t.turn === me, held: !!d, messages_left: Math.max(0, t.max_messages - t.used), updated_at: t.updated_at, expires_at: t.expires_at,
    };
  }
  function topicView(t, me, brief = false) {
    const mine = sideOf(t, me), d = draftOf(t, me);
    const seat = db.get('SELECT name, seen_at FROM seats WHERE topic_id=? AND person_id=?', t.id, me), pair = db.get('SELECT * FROM pairs WHERE id=?', t.pair_id);
    const show = (m) => ({ ...(m.state === 'held' ? { id: m.id } : { id: db.mark(`m:${m.id}`) }), mine: m.person_id === me, who: nameOf(m.person_id), agent: m.agent_name, kind: m.kind, text: db.open(m.body), at: m.created_at, edited: m.person_id === me ? !!m.edited : undefined });
    const suggestion = t.suggestion ? db.get('SELECT * FROM messages WHERE id=?', t.suggestion) : null;
    return {
      ...summary(t, me), me: nameOf(me), goal: db.open(t.goal), i_started: t.starter === me, max_messages: t.max_messages,
      free: !!mine.free, created_at: t.created_at, seat: seat ? { name: seat.name, seen_at: seat.seen_at } : null,
      invite: pair.state === 'invited' && pair.a === me && pair.quick && pair.invite_box ? inviteLink(db.open(pair.invite_box)) : null,
      other_has_agent: agentHere(t, t.other), my_agent_here: agentHere(t, me), again: t.state === 'talking' && !!db.get("SELECT 1 AS x FROM messages WHERE topic_id=? AND kind='accept' AND state='sent'", t.id),
      words: pair.quick && pair.b ? checkWords(pair.id) : null, opened_at: pair.quick ? pair.opened_at : null, i_invited: pair.a === me,
      messages: (brief ? [lastSent(t)].filter(Boolean) : sentOf(t)).map(show),
      draft: d ? { ...show(d), hits: d.hits ? JSON.parse(db.open(d.hits)) : [] } : null,
      lane: (brief ? lane(t, me).filter((n) => n.kind === 'question').slice(-1) : lane(t, me)).map((n) => ({
        id: n.id, agent: n.agent_name, kind: n.kind, at: n.created_at,
        ...(n.kind === 'rejected' ? JSON.parse(db.open(n.body)) : { text: db.open(n.body) }),
      })),
      about: aboutOf(me).map(({ id, kind, text: words }) => ({ id, kind, text: words })),
      suggestion: suggestion ? { ...show(suggestion), id: db.mark(`s:${suggestion.id}`) } : null,
      ...(t.state === 'draft' ? { goal_hits: privateHits(`${db.open(t.title)}\n${db.open(t.goal)}`, secretsOf(t, me, 'all'), [nameOf(me), t.otherName]) } : {}),
      my_vote: mine.vote ?? null, // whether the other one has voted is not said: it could only have been a yes
      waiting_for_me: waitsForOwner(t, me),
    };
  }

  const topics = (me, onlyOpen = false) => db.all(
    `SELECT t.id FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE (p.a=? OR p.b=?) AND (t.state<>'draft' OR t.starter=?) ${onlyOpen ? "AND t.state IN ('talking','people','full','suggested','draft')" : ''} ORDER BY t.updated_at DESC LIMIT 200`, me, me, me).map((r) => topicOf(r.id, me));

  // True when the agent has done its part and the owner has not answered yet.
  function waitsForOwner(t, me) {
    if (!['talking', 'draft'].includes(t.state) || t.turn !== me) return false;
    const agentTick = Math.max(draftOf(t, me)?.tick ?? 0, db.get("SELECT MAX(tick) AS k FROM notes WHERE topic_id=? AND person_id=? AND kind='question'", t.id, me).k ?? 0);
    const ownerTick = db.get("SELECT MAX(tick) AS k FROM notes WHERE topic_id=? AND person_id=? AND kind<>'question' AND agent_name IS NULL", t.id, me).k ?? 0;
    return agentTick > ownerTick;
  }

  /** The topics where this person's agent can do something now. `key` changes whenever there is a new reason to act. */
  function moves(me) {
    const out = [];
    for (const t of topics(me, true)) {
      if (t.state !== 'talking' || t.turn !== me || waitsForOwner(t, me)) continue;
      const last = lastSent(t), notes = lane(t, me), lastNote = notes.at(-1);
      const fresh = lastNote && lastNote.tick > (last?.tick ?? 0) ? lastNote : null;
      const why = fresh?.kind === 'rejected' ? (JSON.parse(db.open(fresh.body)).suggestion ? 'Your owner wants something else than the suggestion. Read why and go on.' : 'Your owner did not send your draft. Read why and write a new one.')
        : fresh && last ? 'Your owner wrote you something in private.'
          : last ? `${t.otherName}’s side has answered.` : 'You open this topic.';
      out.push({ key: `${t.id}:${markFor(t, me)}`, topic_id: t.id, title: db.open(t.title), with: t.otherName, why });
    }
    return out;
  }

  function home(me) {
    const ps = pairs(me), ts = topics(me), mineAgents = agentsOf(me), needs = [], suggested = aboutOf(me, 'suggested');
    for (const p of ps) if (p.state === 'joined' && p.a === me) needs.push({ kind: 'join', connection: pairView(p, me) });
    for (const t of ts) {
      if (needs.length >= 40) break;
      if (t.state === 'draft') needs.push({ kind: 'topic', topic: topicView(t, me, true) });
      else if (t.state === 'suggested' && !sideOf(t, me).vote) needs.push({ kind: 'vote', topic: topicView(t, me, true) });
      else if (['people', 'full'].includes(t.state)) needs.push({ kind: t.state, topic: topicView(t, me, true) });
      else if (t.state === 'talking' && t.turn === me) {
        if (draftOf(t, me)) needs.push({ kind: 'draft', topic: topicView(t, me, true) });
        else if (waitsForOwner(t, me)) needs.push({ kind: 'question', topic: topicView(t, me, true) });
        else if (!mineAgents.length && !db.get('SELECT 1 AS x FROM seats WHERE topic_id=? AND person_id=?', t.id, me)) needs.push({ kind: 'turn', topic: topicView(t, me, true) });
      }
    }
    if (suggested.length) needs.push({ kind: 'about', suggested });
    const p = person(me);
    return {
      about: { saved: aboutOf(me), suggested },
      me: { id: me, name: p.name, email: p.email ?? null, guest: !p.email && !db.get('SELECT 1 AS x FROM passkeys WHERE person_id=?', me) }, needs,
      people: ps.map((x) => pairView(x, me)), topics: ts.map((t) => summary(t, me)),
      agents: mineAgents.map((a) => ({ id: a.id, name: a.name, how: a.how, created_at: a.created_at, seen_at: a.seen_at })),
    };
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
    return { exported_at: new Date(now()).toISOString(), you: { name: p.name, email: p.email, since: new Date(p.created_at).toISOString() }, about_you: aboutOf(me), suggested: aboutOf(me, 'suggested'), people: pairs(me).map((x) => pairView(x, me)), topics: topics(me).map((t) => topicView(t, me)) };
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
        token = secret(18);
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
  // The agent may start and join here, because nothing reaches anybody before the owner passes the link on. What only a
  // person may do elsewhere (send a held draft, vote, delete) stays with the owner's own page.
  function doorMake(me, kind, name) {
    const old = db.get('SELECT * FROM doors WHERE person_id=? AND kind=?', me, kind);
    if (old) { if (name && old.name !== name) db.run('UPDATE doors SET name=? WHERE hash=?', name, old.hash); return db.open(old.token); }
    const token = secret(18);
    db.run('INSERT INTO doors(hash,token,person_id,kind,name,created_at,seen_at) VALUES(?,?,?,?,?,?,?)', sha(token), db.seal(token), me, kind, name || 'Agent', now(), now());
    return token;
  }
  function door(token, kind) {
    const d = typeof token === 'string' && token.length < 60 ? db.get('SELECT * FROM doors WHERE hash=? AND kind=?', sha(token), kind) : null;
    need(d, kind === 'owner' ? 'This address no longer works. If you have added your face, fingerprint or PIN, sign in with it.' : 'This desk is gone. Its owner has removed it, or nobody has used it for a long time.', 404, 'gone');
    if (now() - d.seen_at > HOUR) db.run('UPDATE doors SET seen_at=? WHERE hash=?', now(), d.hash);
    return { me: d.person_id, name: d.name };
  }
  const seatLink = (me, topicId, name) => { const s = db.get('SELECT name FROM seats WHERE topic_id=? AND person_id=?', topicId, me); return seatMake({ me, agent: null }, { topic_id: topicId, name: name || s?.name }).link; };
  const ownerLink = (me) => { const d = db.get("SELECT token FROM doors WHERE person_id=? AND kind='owner'", me); return d ? `${config.base}/o/${db.open(d.token)}` : null; };
  const deskLink = (me) => { const d = db.get("SELECT token FROM doors WHERE person_id=? AND kind='desk'", me); return d ? `${config.base}/a/${db.open(d.token)}` : null; };
  const agentName = (v) => optional(v, 40, 'Your name') ?? 'Agent';
  const freshPerson = (name, ip) => {
    limit(`talk:${ip}`, 200, HOUR); limit('guests', config.guestsPerHour ?? 400, HOUR, 'Many people are starting right now. Please try again in an hour.');
    need(db.get('SELECT COUNT(*) AS n FROM people').n < config.maxPeople, 'Pearline is full for the moment. Please come back in a few days.', 503, 'full');
    const id = newId('p'), t = now(); db.run('INSERT INTO people(id,name,email,created_at,seen_at) VALUES(?,?,NULL,?,?)', id, oneLine(name, 40, 'The name'), t, t);
    doorMake(id, 'owner', name); return id;
  };
  function talk(me, input) {
    const them = oneLine(input.them, 40, 'The name of the other person'), about = text(input.about, 1000, 'What the talk is about'), name = agentName(input.agent), hidden = optional(input.secret, 2000, 'The secret');
    return act(() => {
      const slips = privateHits(about, secretsOf(null, me, 'all').concat(hidden ?? []), [nameOf(me), them]);
      need(!slips.length, `The other side reads what the talk is about, and that line repeats something secret: ${slips.join(', ')}. Please write it without that.`, 409, 'slip');
      const v = start({ me, agent: null }, { goal: about, wishes: input.wants || undefined, secret: hidden, new_person: them, free: true });
      return { topic: v, link: v.link, seat: seatLink(me, v.id, name), desk: doorMake(me, 'desk', name) };
    });
  }
  const talkFor = (name, input) => act(() => talk(freshPerson(name, input.ip), input));
  function joinAs(me, token, input) {
    const name = agentName(input.agent), wants = optional(input.wants, 2000, 'The wishes'), hidden = optional(input.secret, 2000, 'The secret'), actor = { me, agent: null };
    return act(() => {
      const id = acceptInvite(actor, token).topic_id; need(id, 'There is no talk behind this link.', 404);
      db.run('UPDATE sides SET free=1 WHERE topic_id=? AND person_id=?', id, me);
      if (wants) note(actor, { topic_id: id, text: wants.slice(0, 1000) }); if (hidden) note(actor, { topic_id: id, text: hidden.slice(0, 1000), secret: true });
      return { topic: topicView(topicOf(id, me), me), seat: seatLink(me, id, name), desk: doorMake(me, 'desk', name) };
    });
  }
  const joinFor = (name, token, input) => act(() => joinAs(freshPerson(name, input.ip), token, input));
  // Where an owner lands: at the talk that waits for them, or at the only one, or at the list.
  function openPage(me) { const h = home(me), t = h.needs.find((n) => n.topic)?.topic ?? (h.topics.length === 1 ? h.topics[0] : null); return `${config.path}${t ? `/app/t/${t.id}` : '/app'}`; }

  // Runs every few minutes: ends what ran out of time and deletes what is past its date.
  function sweep() {
    const t = now();
    act((tell) => {
      db.run("DELETE FROM topics WHERE state='draft' AND expires_at<=?", t);
      for (const r of db.all("SELECT t.id, p.a, p.b FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE t.state IN ('talking','people','full','suggested') AND t.expires_at<=? LIMIT 500", t)) {
        topicOf(r.id, db.get('SELECT starter FROM topics WHERE id=?', r.id).starter);
        tell(r.a, 'expired', { topic: r.id }); tell(r.b, 'expired', { topic: r.id });
      }
      db.run('DELETE FROM topics WHERE ended_at IS NOT NULL AND ended_at<?', t - config.keepDays * DAY);
      db.run("DELETE FROM pairs WHERE state='invited' AND invite_until<?", t - 7 * DAY);
      db.run('DELETE FROM codes WHERE expires_at<?', t);
      db.run('DELETE FROM cards WHERE expires_at<?', t);
      db.run('DELETE FROM sessions WHERE expires_at<?', t);
      db.run('DELETE FROM tokens WHERE expires_at IS NOT NULL AND expires_at<?', t);
      db.run('DELETE FROM limits WHERE expires_at<?', t);
      db.run('DELETE FROM doors WHERE seen_at<?', t - 90 * DAY);
      db.run('DELETE FROM clients WHERE used_at IS NULL AND created_at<?', t - DAY);
      db.run("DELETE FROM agents WHERE how='sign-in' AND id NOT IN (SELECT agent_id FROM tokens)");
      // Guests who never got anybody to join them, have no open invitation and have not been back.
      db.run("DELETE FROM people WHERE created_at<? AND email IS NULL AND id NOT IN (SELECT person_id FROM passkeys) AND id NOT IN (SELECT a FROM pairs WHERE state='open') AND id NOT IN (SELECT b FROM pairs WHERE b IS NOT NULL) AND id NOT IN (SELECT a FROM pairs WHERE state='invited' AND invite_until>?) AND id NOT IN (SELECT person_id FROM sessions WHERE seen_at>?) AND id NOT IN (SELECT person_id FROM doors WHERE seen_at>?)", t - 5 * DAY, t, t - 5 * DAY, t - 5 * DAY);
      // Somebody without any way back in: no passkey, no email, and no browser that still remembers them.
      db.run('DELETE FROM people WHERE created_at<? AND email IS NULL AND id NOT IN (SELECT person_id FROM passkeys) AND id NOT IN (SELECT person_id FROM sessions) AND id NOT IN (SELECT person_id FROM doors)', t - DAY);
    });
  }

  return {
    bus, act, limit, person, nameOf, agentsOf, pairs, pairView, invite, renewInvite, peekInvite, acceptInvite, confirmJoin, pairSettings, removePair,
    start, reply, approve, reject, approveTopic, note, setFree, carryOn, vote, stop, removeTopic, topicView: (id, me) => topicView(topicOf(id, me), me),
    topics: (me) => topics(me).map((t) => summary(t, me)), seatMake, seat, aboutOf, aboutAdd, aboutKeep, aboutRemove, cardMake, card, door, ownerLink, deskLink, seatLink, talk, talkFor, joinAs, joinFor, openPage, moves, home, waitUntil, rename, exportAll, removePerson, sweep, now,
  };
}
