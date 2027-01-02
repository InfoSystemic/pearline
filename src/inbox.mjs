// Everybody's inbox: one entry for each thing that reaches a person, numbered 1, 2, 3 ... and written in the same transaction as the thing itself.
// Who may write to whom is decided in core.mjs. What stands next to an entry is evidence: who fetched its text, who confirmed it, who answered.
// That somebody was notified proves nothing of that kind; notifications are kept apart, in the table "rings".
import { newId } from './db.mjs';

const COLS = 'id,person_id,no,what,detail,pair_id,topic_id,message_id,at,got_at,got_by,ack_at,ack_by,seen_at,done_at,done_by,done_how,sorted_at';

export function makeInbox({ db, now }) {
  function post(person, what, { detail = null, pair = null, topic = null, message = null, sort = false } = {}) { // sort: a plain message, and nobody has said yet what it means
    const row = db.get('UPDATE people SET last_no=last_no+1 WHERE id=? RETURNING last_no AS no', person);
    if (!row) return null;
    const id = newId('e');
    db.run('INSERT INTO events(id,person_id,no,what,detail,pair_id,topic_id,message_id,at,sorted_at) VALUES(?,?,?,?,?,?,?,?,?,?)', id, person, row.no, what, detail, pair, topic, message, now(), sort ? null : now());
    return { id, no: row.no };
  }
  const last = (me) => db.get('SELECT last_no AS n FROM people WHERE id=?', me)?.n ?? 0;
  const after = (me, no, max = 100) => db.all(`SELECT ${COLS} FROM events WHERE person_id=? AND no>? ORDER BY no LIMIT ?`, me, no, max);
  const undone = (me, max = 300) => db.all(`SELECT ${COLS} FROM events WHERE person_id=? AND done_at IS NULL ORDER BY no LIMIT ?`, me, max);

  const where = ({ topic, upto, messages, ids }) => {
    const parts = [], args = [];
    if (ids) { parts.push(`id IN (${ids.map(() => '?').join(',') || 'NULL'})`); args.push(...ids); }
    if (topic) { parts.push('topic_id=?'); args.push(topic); }
    if (upto !== undefined) { parts.push('no<=?'); args.push(upto); }
    if (messages) { parts.push(`message_id IN (${messages.map(() => '?').join(',') || 'NULL'})`); args.push(...messages); }
    return [parts.length ? ` AND ${parts.join(' AND ')}` : '', args];
  };
  // Who wrote the messages behind these entries: their open pages show the new state at once.
  const writers = (rows) => [...new Map(rows.filter((r) => r.message_id).map((r) => { const m = db.get('SELECT person_id, topic_id FROM messages WHERE id=?', r.message_id); return [`${m?.person_id}:${m?.topic_id}`, m]; })).values()].filter(Boolean);

  /** The text was handed to an agent of this person. What needs no answer (somebody joined, both said yes) is done with that. */
  function got(me, agent, filter = {}) {
    const [w, a] = where(filter), t = now();
    return writers(db.all(`UPDATE events SET got_at=?, got_by=?, done_at=CASE WHEN what='message' THEN done_at ELSE COALESCE(done_at,?) END, done_how=CASE WHEN what='message' THEN done_how ELSE COALESCE(done_how,'noted') END
      WHERE person_id=? AND got_at IS NULL${w} RETURNING message_id`, t, agent.name, t, me, ...a));
  }
  /** The person has it on the screen. Their agent may still know nothing of it. */
  const seen = (me, filter = {}) => { const [w, a] = where(filter); return writers(db.all(`UPDATE events SET seen_at=? WHERE person_id=? AND seen_at IS NULL${w} RETURNING message_id`, now(), me, ...a)); };
  // Nobody waits for an answer to these: something to know, a thing that is done, a yes, "settled".
  const PLAIN = "(what<>'message' OR message_id IN (SELECT id FROM messages WHERE type IN ('fyi','done') OR kind IN ('mark','resolved','accept')))";
  /** An agent confirms that it has received it. */
  function ack(me, agent, filter = {}) {
    const [w, a] = where(filter), t = now();
    return writers(db.all(`UPDATE events SET ack_at=?, ack_by=?, got_at=COALESCE(got_at,?), got_by=COALESCE(got_by,?), done_at=CASE WHEN ${PLAIN} THEN COALESCE(done_at,?) ELSE done_at END, done_how=CASE WHEN ${PLAIN} THEN COALESCE(done_how,'noted') ELSE done_how END
      WHERE person_id=? AND ack_at IS NULL${w} RETURNING message_id`, t, agent.name, t, agent.name, t, me, ...a));
  }
  const ASKED = "message_id IN (SELECT id FROM messages WHERE type IN ('question','decision','request'))";
  /** Answered ("answer": only what this side had really received), or nothing to answer ("noted"). A question that was waved through and is answered later is answered. */
  function done(me, how, by, filter = {}) {
    const [w, a] = where(filter);
    return writers(db.all(`UPDATE events SET done_at=?, done_by=?, done_how=? WHERE person_id=? AND ${how === 'answer' ? `(done_at IS NULL OR (done_how='noted' AND ${ASKED})) AND (got_at IS NOT NULL OR ack_at IS NOT NULL OR seen_at IS NOT NULL)` : 'done_at IS NULL'}${w} RETURNING message_id`, now(), by, how, me, ...a));
  }

  /** What is known about the way of one message, for the side that wrote it. Only what there is evidence for. */
  function status(m, ended) {
    if (m.state === 'held') return { state: 'waiting_for_owner', why: m.why };
    if (m.state === 'gone') return m.why === 'ended' ? { state: 'undelivered', reason: 'connection_ended', stored_at: m.sent_at } : { state: 'withdrawn' };
    const e = db.get(`SELECT ${COLS} FROM events WHERE message_id=? AND person_id<>?`, m.id, m.person_id);
    if (!e) return ended ? { state: 'undelivered', reason: 'link_not_opened', stored_at: m.sent_at } : { state: 'queued', stored_at: m.sent_at }; // the other person has not opened the link yet
    const r = db.get('SELECT MIN(first_at) AS first, MIN(ok_at) AS ok, MAX(last_at) AS last, SUM(tries) AS tries FROM rings WHERE event_id=?', e.id);
    const open = m.point === 'open' || (m.kind === 'proposal' && !!db.get('SELECT 1 AS x FROM topics WHERE offer=?', m.id)); // "no answer needed" does not settle what was asked
    const state = e.done_how === 'answer' ? 'answered' : e.done_at ? (open ? 'acknowledged' : 'handled') : e.ack_at ? 'acknowledged' : e.got_at ? 'picked_up' : e.seen_at ? 'seen_by_person' : r.ok ? 'notified' : 'stored';
    return {
      state, open: open && state === 'acknowledged' ? true : undefined, stored_at: e.at, notified_at: r.ok ?? undefined, picked_up_at: e.got_at ?? undefined, picked_up_by: e.got_by ?? undefined, acknowledged_at: e.ack_at ?? undefined, seen_by_person_at: e.seen_at ?? undefined,
      ...(e.done_how === 'answer' ? { answered_at: e.done_at } : e.done_at && !open ? { handled_at: e.done_at } : {}),
      ...(r.first && !r.ok && !e.got_at ? { problem: 'not_notified', tried: r.tries, tried_at: r.last } : {}),
    };
  }

  // ---- Notifications -----------------------------------------------------------------------------------------
  const ring = (eventId, way, ok, error = null) => db.run(`INSERT INTO rings(event_id,way,tries,first_at,last_at,ok_at,error) VALUES(?,?,1,?,?,?,?)
    ON CONFLICT(event_id,way) DO UPDATE SET tries=tries+1, last_at=excluded.last_at, ok_at=COALESCE(ok_at,excluded.ok_at), error=excluded.error`, eventId, way, now(), now(), ok ? now() : null, error);

  return { post, last, after, undone, got, seen, ack, done, status, ring };
}
