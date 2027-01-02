// What somebody still has to do is brought up again until it is done. That an agent has confirmed something does not book a hotel. So Pearline wakes the agents
// of the one who has to act: before the date, on the day and after it; for what nobody has answered yet, after one, three and seven days. Everything at once,
// in the morning, and at most once a day. A reminder somebody asked for comes on its day in any case. All of it is private: the other side sees none of it.

const HOUR = 3_600_000, DAY = 24 * HOUR, NEVER = 4_102_444_800_000, MORNING = 9;
const ASKED = [1, 3, 7], SETTLE = [2, 5, 10, 20, 40], LOOSE = [2, 7, 14, 30, 60], DUE = [-7, -3, -1, 0, 1, 3, 7, 14, 21];
const MESSAGES = ['request', 'decision', 'question'];
export const zoneOk = (tz) => { try { return typeof tz === 'string' && tz.length < 60 && !!new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { return false; } };

export function makeRemind({ db, now, act, inbox, need, calls, quiet, otherOf, turn }) {
  const person = (id) => db.get('SELECT * FROM people WHERE id=?', id);
  const offset = (tz, t) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(t / 60_000) * 60_000; };
  const iso = (t) => new Date(t).toISOString().slice(0, 10), plus = (day, n) => iso(Date.parse(day) + n * DAY);
  const dayOf = (who, t) => { const tz = person(who)?.tz; return iso(tz ? t + offset(tz, t) : t); };
  // Nine in the morning where this person lives. As long as we do not know where that is: the time of day at which the thing was written.
  const morning = (who, day, since) => { const tz = person(who)?.tz, t = Date.parse(day) + MORNING * HOUR; return tz ? t - offset(tz, t) : Date.parse(day) + (since % DAY); };

  /** What a reminder is about, as it stands now. Null if this person has nothing to do with it anymore. */
  function item(who, ref) {
    if (ref.startsWith('n_')) {
      const q = db.get("SELECT s.*, p.a, p.b FROM sheet s JOIN pairs p ON p.id=s.pair_id WHERE s.eid=? AND s.kind='settle' AND s.state='open' AND p.state='open' AND (p.a=? OR p.b=?)", ref, who, who);
      if (q) { const p = db.get('SELECT * FROM pairs WHERE id=?', q.pair_id), v = q.views ? JSON.parse(db.open(q.views)) : {}, other = otherOf(p, who); return quiet(p, who) || !turn(q, [p.a, p.b]).includes(who) ? null : { who, ref, text: db.open(q.body), due: q.due, asked: true, settle: true, mine: v[who], theirs: v[other], since: q.changed_at, with: calls(p, who), pair: p.id }; }
      const r = db.get("SELECT s.*, p.state AS pstate FROM sheet s JOIN pairs p ON p.id=s.pair_id WHERE s.eid=? AND s.kind='todo' AND s.state='open' AND (s.who=? OR s.who='both') AND p.state='open'", ref, who); if (!r) return null;
      const p = db.get('SELECT * FROM pairs WHERE id=?', r.pair_id); if (quiet(p, who)) return null; const asked = !!r.asked_by && r.asked_by !== who;
      return { who, ref, text: db.open(r.body), due: r.due, asked, own: asked && r.made_by === who, since: (asked ? null : r.taken_at) ?? r.changed_at, with: calls(p, who), pair: r.pair_id };
    }
    const m = db.get(`SELECT m.*, t.pair_id, t.state AS tstate FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.mid=? AND m.state='sent' AND m.point='open' AND m.fixed_by IS NULL AND m.person_id<>?`, ref, who); if (!m || !['talking', 'people', 'suggested', 'decided'].includes(m.tstate)) return null;
    const p = db.get('SELECT * FROM pairs WHERE id=?', m.pair_id); if (p.state !== 'open' || otherOf(p, m.person_id) !== who || quiet(p, who)) return null;
    return { who, ref, text: db.open(m.body), due: null, asked: true, message: m.type, since: m.sent_at, with: calls(p, who), pair: p.id, topic: m.topic_id };
  }
  function next(x, n) {
    if (x.due && !x.asked) { for (const d of DUE) { const t = morning(x.who, plus(x.due, d), x.since); if (t > now() + 3 * HOUR) return t; } return null; }
    const days = x.settle ? SETTLE : x.asked ? ASKED : LOOSE; if (n >= days.length) return null;
    let t = morning(x.who, dayOf(x.who, x.since + days[n] * DAY), x.since); if (t <= now()) t = morning(x.who, dayOf(x.who, now() + DAY), x.since);
    if (x.due) { const last = morning(x.who, x.due, x.since); if (last > now() + 3 * HOUR && last < t) t = last; } // asked for a day that comes sooner
    return t;
  }
  /** Something has changed: from here on it is counted anew. A day the person has named themselves stays. */
  function plan(ref, people) {
    for (const who of people) {
      if (!who || who === '?' || !person(who)) continue;
      const x = item(who, ref), old = db.get('SELECT * FROM reminders WHERE person_id=? AND ref=?', who, ref);
      if (!x) { if (old) db.run('DELETE FROM reminders WHERE person_id=? AND ref=?', who, ref); continue; }
      if (old?.own && old.at > now()) continue; const t = next(x, 0) ?? NEVER;
      db.run('INSERT INTO reminders(person_id,ref,at,n,own) VALUES(?,?,?,0,0) ON CONFLICT(person_id,ref) DO UPDATE SET at=excluded.at, n=0, own=0', who, ref, t);
    }
  }
  /** "Remind me on Friday": a day, or a day with a time. */
  function when(who, v) {
    const s = String(v ?? '').trim(), day = /^\d{4}-\d\d-\d\d$/.test(s), known = Number.isFinite(Date.parse(s)), t = !known ? NaN : day ? morning(who, s, now()) : Date.parse(s); need((day || /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(s)) && Number.isFinite(t), 'Write remind_on as a day, such as 2027-01-20, or as a time with its zone, such as 2027-01-20T18:00+07:00.');
    need(t < now() + 400 * DAY, 'That is more than a year away.'); if (day && t <= now() && Date.parse(s) + 2 * DAY > now()) return now() + HOUR; // today, and nine is over
    need(t > now() - HOUR, 'That time is over already.'); return Math.max(t, now() + 60_000);
  }
  const set = (who, ref, at) => { need(item(who, ref), 'Only something this person has to do can be brought up again.', 409); db.run('INSERT INTO reminders(person_id,ref,at,n,own) VALUES(?,?,?,0,1) ON CONFLICT(person_id,ref) DO UPDATE SET at=excluded.at, own=1', who, ref, at); };
  const at = (who, ref) => { const r = db.get('SELECT at FROM reminders WHERE person_id=? AND ref=?', who, ref); return r && r.at < NEVER && person(who)?.remind !== 0 ? r.at : null; };

  /** Every minute. Whoever has something to do hears of all of it with one event. */
  function run() {
    for (const { who } of db.all('SELECT DISTINCT person_id AS who FROM reminders WHERE at<=? LIMIT 200', now())) act((tell) => {
      const me = person(who), rows = db.all('SELECT * FROM reminders WHERE person_id=? AND (at<=? OR (own=0 AND at<=?)) ORDER BY at', who, now(), now() + 12 * HOUR), wanted = rows.some((r) => r.own && r.at <= now()), live = [];
      if (!wanted && me.reminded_at && now() - me.reminded_at < 20 * HOUR) { db.run('UPDATE reminders SET at=? WHERE person_id=? AND own=0 AND at<=?', me.reminded_at + 24 * HOUR, who, now()); return; }
      for (const r of rows) { const x = item(who, r.ref); if (!x) db.run('DELETE FROM reminders WHERE person_id=? AND ref=?', who, r.ref); else if (!me.remind && !r.own) db.run('UPDATE reminders SET at=?, n=n+1 WHERE person_id=? AND ref=?', next(x, r.n + 1) ?? NEVER, who, r.ref); else live.push([r, x]); }
      if (!live.length) return;
      const pairs = new Set(live.map(([, x]) => x.pair)), e = inbox.post(who, 'owner', { detail: 'todo', pair: pairs.size === 1 ? [...pairs][0] : null }); if (!e) return;
      for (const [r, x] of live) db.run('UPDATE reminders SET n=n+1, at=?, own=0, event_id=? WHERE person_id=? AND ref=?', next(x, r.n + 1) ?? NEVER, e.id, who, r.ref);
      db.run('UPDATE people SET reminded_at=? WHERE id=?', now(), who); tell(who, 'event', { no: e.no, event: e.id }); tell(who, 'todo', {});
    });
    db.run("DELETE FROM reminders WHERE (ref LIKE 'n!_%' ESCAPE '!' AND ref NOT IN (SELECT eid FROM sheet)) OR (ref LIKE 'm!_%' ESCAPE '!' AND ref NOT IN (SELECT mid FROM messages))");
  }

  const days = (who, due) => { const n = Math.round((Date.parse(due) - Date.parse(dayOf(who, now()))) / DAY); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 1 ? `in ${n} days` : n === -1 ? 'since yesterday' : `${-n} days ago`; };
  /** What to bring up, for the event that has just woken an agent. What is done by now is left out. */
  const about = (who, eventId) => db.all('SELECT ref FROM reminders WHERE person_id=? AND event_id=? ORDER BY at', who, eventId).map((r) => item(who, r.ref)).filter(Boolean)
    .map((x) => ({ ...x, line: x.settle ? `Still to settle with ${x.with}: “${x.text}” (${x.ref})${x.theirs ? `. ${x.with}’s side would like: “${x.theirs}”` : ''}${x.mine ? `. Your side said: “${x.mine}”` : '. Your side has not said anything yet'}. It is your side’s turn: find out what your person wants, and propose something that suits both (create_proposal with settles)` : x.message ? `${x.with}’s side asked on ${iso(x.since)}, and it is still open: “${x.text.slice(0, 300)}” (${x.ref})` : x.asked ? `${x.own ? 'Still without a yes or no' : `${x.with}’s side still waits for a yes or no`}: “${x.text}”${x.due ? `, by ${x.due}, ${days(who, x.due)}` : ''} (${x.ref})` : `Still to do: “${x.text}”${x.due ? `, by ${x.due}, ${days(who, x.due)}` : ''}, with ${x.with} (${x.ref})` }));

  return { plan, when, set, at, run, about, watchMessage: (m, who) => { if (MESSAGES.includes(m.type)) plan(m.mid, [who]); }, zone: (who, tz) => { if (zoneOk(tz) && person(who)?.tz !== tz) db.run('UPDATE people SET tz=? WHERE id=?', tz, who); }, switch: (who, on) => db.run('UPDATE people SET remind=? WHERE id=?', on ? 1 : 0, who), on: (who) => person(who)?.remind !== 0};
}
