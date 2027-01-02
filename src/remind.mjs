// What somebody still has to do is brought up again until it is done. That an agent has confirmed something does not book a hotel. So Pearline wakes the agents
// of the one who has to act: before the date, on the day and after it; for what nobody has answered yet, after one, three and seven days. Everything at once,
// in the morning, and at most once a day. What has no date and was brought up before comes along with the rest, rather than on a day of its own. The same goes for what only a person can move on in a conversation: a yes, a word to their agent, a message to send. A reminder somebody asked for comes on its day in any case. All of it is private: the other side sees none of it.

const HOUR = 3_600_000, DAY = 24 * HOUR, NEVER = 4_102_444_800_000, MORNING = 9;
const ROUTINE = { week: [-1, 0, 1, 3], '2_weeks': [-1, 0, 1, 3, 7] }, ROUND = { day: 1, workday: 1, week: 7, '2_weeks': 14 }, MONTHS = { month: 1, quarter: 3, year: 12 };
export const EVERY = [...Object.keys(ROUND), ...Object.keys(MONTHS)];
const ASKED = [1, 3, 7], SETTLE = [2, 5, 10, 20, 40], LOOSE = [2, 7, 14, 30, 60], DUE = [-7, -3, -1, 0, 1, 3, 7, 14, 21], WAIT = [1, 3, 7, 14, 30];
const MESSAGES = ['decision', 'question'], SORT = [30 * 60_000, DAY, 3 * DAY]; // requests stand on the sheet
export const zoneOk = (tz) => { try { return typeof tz === 'string' && tz.length < 60 && !!new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { return false; } };

export function makeRemind({ db, now, act, inbox, need, calls, quiet, otherOf, turn, watch, waitIn }) {
  let round = 0; // when all conversations were gone through the last time
  const person = (id) => db.get('SELECT * FROM people WHERE id=?', id);
  const offset = (tz, t) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(t / 60_000) * 60_000; };
  const iso = (t) => new Date(t).toISOString().slice(0, 10), plus = (day, n) => iso(Date.parse(day) + n * DAY);
  const dayOf = (who, t) => { const tz = person(who)?.tz; return iso(tz ? t + offset(tz, t) : t); };
  // Nine in the morning where this person lives. As long as we do not know where that is: the time of day at which the thing was written.
  const morning = (who, day, since) => { const tz = person(who)?.tz, t = Date.parse(day) + MORNING * HOUR; return tz ? t - offset(tz, t) : Date.parse(day) + (since % DAY); };

  // ---- Peace and quiet ---------------------------------------------------------------------------------------------
  const clock = (s) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s ?? ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  /** Until when this person wants to be left alone, or null. By their own word ("I am resting until six"), or because it is their night. */
  function hushed(who) {
    const me = person(who); if (!me) return null; let until = me.rest_until > now() ? me.rest_until : null; const from = clock(me.quiet_from), to = clock(me.quiet_to);
    if (from !== null && to !== null && from !== to) { const local = now() + (me.tz ? offset(me.tz, now()) : 0), min = Math.floor((local % DAY) / 60_000), inside = from < to ? min >= from && min < to : min >= from || min < to; if (inside) { const left = (to - min + 1440) % 1440, t = Math.floor(now() / 60_000) * 60_000 + left * 60_000; until = Math.max(until ?? 0, t); } }
    return until;
  }
  /** Something has come while they rest. Their agent may see to it, and hears of everything once more when they are back. */
  function later(who) { const t = hushed(who); if (t) db.run('UPDATE people SET digest_at=? WHERE id=?', t, who); }
  const localTime = (who, t) => { const tz = person(who)?.tz, d = new Date(tz ? t + offset(tz, t) : t).toISOString(); return `${d.slice(11, 16)}${tz ? '' : ' UTC'}${d.slice(0, 10) === dayOf(who, now()) ? '' : ` on ${d.slice(0, 10)}`}`; };
  /** What an agent sets because its person has said so, or the person in the settings. Left out: stays as it is. Empty: off. */
  function availability(who, x) {
    if (x.timezone !== undefined) { need(zoneOk(x.timezone), 'This is not a time zone. Write it as Asia/Bangkok or America/Denver.'); db.run('UPDATE people SET tz=? WHERE id=?', x.timezone, who); }
    if (x.quiet_from !== undefined || x.quiet_to !== undefined) { const off = !x.quiet_from && !x.quiet_to; need(off || (clock(x.quiet_from) !== null && clock(x.quiet_to) !== null), 'Write quiet hours as 22:00 and 07:00, both of them, or leave both empty to switch them off.'); need(off || person(who).tz, 'Say where your person lives first: timezone, such as Asia/Bangkok. Otherwise 22:00 means nothing.'); db.run('UPDATE people SET quiet_from=?, quiet_to=? WHERE id=?', off ? null : x.quiet_from, off ? null : x.quiet_to, who); }
    if (x.resting_until !== undefined) { const t = x.resting_until ? Date.parse(x.resting_until) : null; need(t === null || (/T\d\d:\d\d/.test(x.resting_until) && /(Z|[+-]\d\d:\d\d)$/.test(x.resting_until) && Number.isFinite(t)), 'Write resting_until as a time with its zone, such as 2027-01-20T18:00+07:00.'); need(t === null || (t > now() && t < now() + 30 * DAY), 'That time is over already, or more than a month away.'); db.run('UPDATE people SET rest_until=?, digest_at=? WHERE id=?', t, t ?? now(), who); } // when it is over, their agent is woken once
    if (x.interrupt_for !== undefined) db.run('UPDATE people SET wake_for=? WHERE id=?', String(x.interrupt_for ?? '').trim() ? db.seal(String(x.interrupt_for).trim().slice(0, 300)) : null, who);
    if (x.follow_up !== undefined) db.run('UPDATE people SET remind=? WHERE id=?', x.follow_up ? 1 : 0, who);
    const me = person(who), until = hushed(who); return { timezone: me.tz ?? null, quiet_from: me.quiet_from, quiet_to: me.quiet_to, resting_until: me.rest_until > now() ? me.rest_until : null, hushed_until: until, hushed_until_local: until ? localTime(who, until) : null, follow_up: !!me.remind, wake_for: wakeFor(who) };
  }
  const wakeFor = (who) => { const w = person(who)?.wake_for; return w ? db.open(w) : null; };
  /** The moment something is due: the time that was named, or the end of that day where this person lives. */
  const deadline = (who, due) => { if (!due) return null; if (due.length > 10) return Date.parse(due); const tz = person(who)?.tz, t = Date.parse(due) + DAY - 60_000; return tz ? t - offset(tz, t) : t; };
  /** What a reminder is about, as it stands now. Null if this person has nothing to do with it anymore. */
  function item(who, ref) {
    if (ref.startsWith('t_')) { const [id, what, key] = ref.split(':'), x = waitIn(id, who); return !x || x.what !== what || x.key !== key || quiet(x.pair, who) ? null : { who, ref, wait: what, key, topic: id, text: x.text, due: x.due ?? null, asked: true, since: x.since, with: calls(x.pair, who), pair: x.pair.id }; }
    if (ref.startsWith('n_')) {
      const q = db.get("SELECT s.*, p.a, p.b FROM sheet s JOIN pairs p ON p.id=s.pair_id WHERE s.eid=? AND s.kind='settle' AND s.state='open' AND p.state='open' AND (p.a=? OR p.b=?)", ref, who, who);
      if (q) { const p = db.get('SELECT * FROM pairs WHERE id=?', q.pair_id), v = q.views ? JSON.parse(db.open(q.views)) : {}, other = otherOf(p, who); return quiet(p, who) || !turn(q, [p.a, p.b]).includes(who) ? null : { who, ref, text: db.open(q.body), due: q.due, asked: true, settle: true, mine: v[who], theirs: v[other], since: q.changed_at, with: calls(p, who), pair: p.id }; }
      const g = db.get("SELECT s.*, p.a, p.b FROM sheet s JOIN pairs p ON p.id=s.pair_id WHERE s.eid=? AND s.kind='agreement' AND s.state='open' AND p.state='open' AND (p.a=? OR p.b=?)", ref, who, who); // an agreement brings up the day to look at it again, and the amounts it counts
      if (g) { const p = db.get('SELECT * FROM pairs WHERE id=?', g.pair_id), w = quiet(p, who) ? null : watch(g, who, calls(p, who)); return !w || !(w.say.length + w.days.length) ? null : { who, ref, text: db.open(g.body), due: null, deal: true, say: w.say, days: w.days, asked: false, since: g.created_at, with: calls(p, who), pair: p.id }; }
      const k = db.get("SELECT s.* FROM sheet s JOIN pairs p ON p.id=s.pair_id WHERE s.eid=? AND s.kind='note' AND s.state='open' AND p.state='open' AND (p.a=? OR p.b=?)", ref, who, who); // it comes up only on a day somebody has named for themselves
      if (k) { const p = db.get('SELECT * FROM pairs WHERE id=?', k.pair_id); return quiet(p, who) ? null : { who, ref, note: true, text: db.open(k.body), due: k.due, asked: false, since: k.changed_at, with: calls(p, who), pair: p.id }; }
      const r = db.get("SELECT s.*, p.state AS pstate FROM sheet s JOIN pairs p ON p.id=s.pair_id WHERE s.eid=? AND s.kind='todo' AND s.state='open' AND (s.who=? OR s.who='both') AND p.state='open'", ref, who); if (!r) return null;
      const p = db.get('SELECT * FROM pairs WHERE id=?', r.pair_id); if (quiet(p, who)) return null; const asked = !!r.asked_by && r.asked_by !== who;
      const x = r.extra ? JSON.parse(db.open(r.extra)) : {}; return { who, ref, text: db.open(r.body), due: r.due, every: x.every, condition: x.condition, first: x.after ? (() => { const y = db.get("SELECT body FROM sheet WHERE eid=? AND state='open'", x.after); return y ? db.open(y.body).slice(0, 160) : undefined; })() : undefined, stage: x.stage, stage_note: x.stage_note, asked, own: asked && r.made_by === who, since: (asked ? null : r.taken_at) ?? r.changed_at, with: calls(p, who), pair: r.pair_id };
    }
    const u = db.get("SELECT m.*, e.pair_id, e.topic_id AS topic FROM events e JOIN messages m ON m.id=e.message_id JOIN pairs p ON p.id=e.pair_id WHERE m.mid=? AND e.person_id=? AND e.sorted_at IS NULL AND m.state='sent' AND m.fixed_by IS NULL AND p.state='open'", ref, who);
    if (u) { const p = db.get('SELECT * FROM pairs WHERE id=?', u.pair_id); return quiet(p, who) ? null : { who, ref, text: db.open(u.body), due: null, asked: true, sort: true, since: u.sent_at, with: calls(p, who), pair: p.id, topic: u.topic }; }
    const m = db.get(`SELECT m.*, t.pair_id, t.state AS tstate FROM messages m JOIN topics t ON t.id=m.topic_id WHERE m.mid=? AND m.state='sent' AND m.point='open' AND m.fixed_by IS NULL AND m.person_id<>?`, ref, who); if (!m || !['talking', 'people', 'suggested', 'decided'].includes(m.tstate)) return null;
    const p = db.get('SELECT * FROM pairs WHERE id=?', m.pair_id); if (p.state !== 'open' || otherOf(p, m.person_id) !== who || quiet(p, who)) return null;
    return { who, ref, text: db.open(m.body), due: null, asked: true, message: m.type, since: m.sent_at, with: calls(p, who), pair: p.id, topic: m.topic_id };
  }
  function next(x, n) {
    if (x.note) return null;
    if (x.deal) { const t = x.days.map((d) => morning(x.who, d, x.since)).filter((v) => v > now()); return t.length ? Math.min(...t) : null; }
    if (x.sort) return n < SORT.length ? Math.max(x.since + SORT[n], now() + SORT[0]) : null;
    const at1 = x.due ? deadline(x.who, x.due) : null, day1 = x.due?.slice(0, 10), exact = x.due?.length > 10; // a time that was named: also hours before, and an hour after
    const often = ['day', 'workday'].includes(x.every), around = !x.every ? DUE : often ? (exact ? [] : [0]) : ROUTINE[x.every] ?? DUE.slice(1, 7), hours = !exact ? [] : often ? [-1] : x.every ? [-3, 1] : [-3, -1, 1]; // what comes back every week needs no week of notice
    const moments = !x.due ? [] : [...around.map((d) => morning(x.who, plus(day1, d), x.since)).filter((t) => !exact || t < at1 - 4 * HOUR || t > at1 + 4 * HOUR).filter((t) => t > now() + (exact ? 0.25 : 3) * HOUR), ...hours.map((h) => at1 + h * HOUR).filter((t) => t > now() + 0.25 * HOUR)].sort((a, b) => a - b);
    if (x.due && !x.asked) return moments[0] ?? null;
    const days = x.wait ? WAIT : x.settle ? SETTLE : x.asked ? ASKED : LOOSE; if (n >= days.length) return moments.find((v) => v >= at1 - DAY) ?? null;
    let t = morning(x.who, dayOf(x.who, x.since + days[n] * DAY), x.since); if (t <= now()) t = morning(x.who, dayOf(x.who, now() + DAY), x.since);
    const soon = moments.find((v) => v >= at1 - DAY); if (soon && soon < t) t = soon; // asked for a day that comes sooner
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
  /** What waits in a conversation for each of the two. As long as it is the same thing, its days go on; something new begins anew. */
  function watchTopic(id) {
    const p = db.get('SELECT p.a, p.b FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE t.id=?', id); if (!p) { db.run('DELETE FROM reminders WHERE substr(ref,1,?)=?', id.length + 1, `${id}:`); return; }
    for (const who of [p.a, p.b]) { if (!who || who === '?') continue; const x = waitIn(id, who), ref = x ? `${id}:${x.what}:${x.key}` : ''; db.run('DELETE FROM reminders WHERE person_id=? AND substr(ref,1,?)=? AND ref<>?', who, id.length + 1, `${id}:`, ref); if (x && !db.get('SELECT 1 AS x FROM reminders WHERE person_id=? AND ref=?', who, ref)) plan(ref, [who]); }
  }
  /** "Remind me on Friday": a day, or a day with a time. */
  function when(who, v) {
    const s = String(v ?? '').trim(), day = /^\d{4}-\d\d-\d\d$/.test(s), known = Number.isFinite(Date.parse(s)), t = !known ? NaN : day ? morning(who, s, now()) : Date.parse(s); need((day || /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(s)) && Number.isFinite(t), 'Write remind_on as a day, such as 2027-01-20, or as a time with its zone, such as 2027-01-20T18:00+07:00.');
    need(t < now() + 400 * DAY, 'That is more than a year away.'); if (day && t <= now() && Date.parse(s) + 2 * DAY > now()) return now() + HOUR; // today, and nine is over
    need(t > now() - HOUR, 'That time is over already.'); return Math.max(t, now() + 60_000);
  }
  /** When something that comes back is due the next time. Rounds that were missed are not made up for. The hour stays the hour on that person's clock, also when the clocks change. */
  function following(who, due, { every, until, anchor }, after = now()) {
    const clock1 = due.slice(10), first = Number(anchor) || Number(due.slice(8, 10)); let d = due.slice(0, 10);
    const step = () => { if (ROUND[every]) { let t = Date.parse(d) + ROUND[every] * DAY; if (every === 'workday') while ([0, 6].includes(new Date(t).getUTCDay())) t += DAY; return iso(t); } const [y, m] = d.split('-').map(Number), k = m - 1 + MONTHS[every]; return iso(Date.UTC(y, k, Math.min(first, new Date(Date.UTC(y, k + 1, 0)).getUTCDate()))); };
    const zone1 = () => { const tz = person(who)?.tz, m = /^(T\d\d:\d\d)([+-])(\d\d):(\d\d)$/.exec(clock1); if (!tz || !m) return clock1; const was = (m[2] === '-' ? -1 : 1) * (Number(m[3]) * 60 + Number(m[4])), of = (t) => Math.round(offset(tz, t) / 60_000); if (of(Date.parse(due)) !== was) return clock1; const o = of(Date.parse(`${d}${clock1}`)), a = Math.abs(o); return `${m[1]}${o < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`; };
    do d = step(); while (deadline(who, `${d}${clock1}`) <= after); return until && d > until ? null : `${d}${zone1()}`;
  }
  const set = (who, ref, at) => { need(item(who, ref), 'Only something this person has to do can be brought up again.', 409); db.run('INSERT INTO reminders(person_id,ref,at,n,own) VALUES(?,?,?,0,1) ON CONFLICT(person_id,ref) DO UPDATE SET at=excluded.at, own=1', who, ref, at); };
  const at = (who, ref) => { const r = db.get('SELECT at FROM reminders WHERE person_id=? AND ref=?', who, ref); return r && r.at < NEVER && person(who)?.remind !== 0 ? r.at : null; };

  /** Every minute. Whoever has something to do hears of all of it with one event. */
  function run() {
    if (now() - round > HOUR) { round = now(); act(() => { for (const { id } of db.all("SELECT t.id FROM topics t JOIN pairs p ON p.id=t.pair_id WHERE p.state='open' AND t.state IN ('draft','talking','people','suggested')")) watchTopic(id); }); }
    for (const { who } of db.all('SELECT DISTINCT person_id AS who FROM reminders WHERE at<=? LIMIT 200', now())) act((tell) => {
      const near = (x) => { if (!x?.due || x.due.length <= 10) return false; const d = deadline(who, x.due) - now(); return d < 4 * HOUR && d > -2 * HOUR; }; // a deadline within hours waits for nothing
      const me = person(who), soon = (r) => r.at <= now() || (!r.own && (r.at <= now() + 12 * HOUR || (r.n > 0 && ((x) => !!x && !x.due && !x.sort && !x.deal)(item(who, r.ref))))), rows = db.all('SELECT * FROM reminders WHERE person_id=? AND (at<=? OR (own=0 AND at<=?)) ORDER BY at', who, now(), now() + 60 * HOUR).filter(soon), hard = rows.some((r) => r.at <= now() && near(item(who, r.ref))), wanted = hard || rows.some((r) => r.at <= now() && (r.own || (r.n === 0 && item(who, r.ref)?.sort))), rest = hard ? null : hushed(who), live = []; // the first word about something unsorted does not wait for the morning
      if (rest) { db.run('UPDATE reminders SET at=? WHERE person_id=? AND at<=?', rest + 60_000, who, now()); return; }
      if (!wanted && me.reminded_at && now() - me.reminded_at < 20 * HOUR) { db.run('UPDATE reminders SET at=? WHERE person_id=? AND own=0 AND at<=?', me.reminded_at + 24 * HOUR, who, now()); return; }
      for (const r of rows) { const x = item(who, r.ref); if (!x) db.run('DELETE FROM reminders WHERE person_id=? AND ref=?', who, r.ref); else if ((!me.remind && !r.own) || (x.deal && !x.say.length)) db.run('UPDATE reminders SET at=?, n=n+1 WHERE person_id=? AND ref=?', next(x, r.n + 1) ?? NEVER, who, r.ref); else live.push([r, x]); }
      if (!live.length) return;
      const pairs = new Set(live.map(([, x]) => x.pair)), e = inbox.post(who, 'owner', { detail: 'todo', pair: pairs.size === 1 ? [...pairs][0] : null }); if (!e) return;
      for (const [r, x] of live) db.run('UPDATE reminders SET n=n+1, at=?, own=0, event_id=? WHERE person_id=? AND ref=?', next(x, r.n + 1) ?? NEVER, e.id, who, r.ref);
      db.run('UPDATE people SET reminded_at=? WHERE id=?', now(), who); tell(who, 'event', { no: e.no, event: e.id }); tell(who, 'todo', {});
    });
    for (const { id } of db.all('SELECT id FROM people WHERE digest_at<=? LIMIT 200', now())) act((tell) => { if (hushed(id)) { later(id); return; } db.run('UPDATE people SET digest_at=NULL, rest_until=CASE WHEN rest_until<=? THEN NULL ELSE rest_until END WHERE id=?', now(), id); const e = inbox.post(id, 'owner', { detail: 'rested' }); if (e) tell(id, 'event', { no: e.no, event: e.id }); });
    for (const e of db.all("SELECT e.person_id AS who, m.mid FROM events e JOIN messages m ON m.id=e.message_id WHERE e.sorted_at IS NULL AND e.person_id IN (SELECT person_id FROM agents UNION SELECT person_id FROM doors WHERE kind='desk') AND m.mid NOT IN (SELECT ref FROM reminders WHERE person_id=e.person_id) LIMIT 200")) plan(e.mid, [e.who]);
    db.run("DELETE FROM reminders WHERE (ref LIKE 'n!_%' ESCAPE '!' AND ref NOT IN (SELECT eid FROM sheet)) OR (ref LIKE 'm!_%' ESCAPE '!' AND ref NOT IN (SELECT mid FROM messages))");
  }

  const days = (who, due) => { const n = Math.round((Date.parse(due.slice(0, 10)) - Date.parse(dayOf(who, now()))) / DAY); return due.length > 10 ? (deadline(who, due) < now() ? `${Math.max(1, Math.round((now() - deadline(who, due)) / HOUR))} h ago` : `in ${Math.max(1, Math.round((deadline(who, due) - now()) / HOUR))} h`) : n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 1 ? `in ${n} days` : n === -1 ? 'since yesterday' : `${-n} days ago`; };
  // Brought up three times, and nothing has moved: saying it again does not help. Then the way is changed, not the volume.
  const stuck = (x, n) => (x.deal || x.sort || x.note || (x.due && !x.asked && !x.settle ? now() < deadline(x.who, x.due) + 2.5 * DAY : n < 3) ? '' : `. ${n < 3 ? 'It is late, and nothing has moved' : `This is the ${n}${n === 3 ? 'rd' : 'th'} time`}: do not just say it again. Ask what is in the way, and suggest another way: a smaller step, another date, somebody else who does it, or a change in what the two have agreed on`);
  /** What to bring up, for the event that has just woken an agent. What is done by now is left out. */
  const about = (who, eventId) => db.all('SELECT ref, n FROM reminders WHERE person_id=? AND event_id=? ORDER BY at', who, eventId).map((r) => [item(who, r.ref), r.n]).filter(([x]) => x && (!x.deal || x.say.length))
    .map(([x, n]) => ({ ...x, line: `${line(x, who)}${stuck(x, n)}` }));
  // What only the person can move on. The agent cannot do it for them, but it can make it easy.
  const WORD = {
    decide: (x) => `Only a yes or no is missing, since ${iso(x.since)}: both agents find this good: “${x.text.slice(0, 600)}” (with ${x.with}, ${x.topic}). Nobody can give it for your person. Say in one sentence what it means for them and what you would do`,
    proposal: (x) => `${x.with}’s side proposed this on ${iso(x.since)}, and nobody has answered: “${x.text.slice(0, 600)}” (${x.key}, in ${x.topic}). Find out whether your person can live with it: accept_proposal, or a better one (create_proposal)`,
    send: (x) => `What you wrote to ${x.with} has not gone out. Since ${iso(x.since)} it waits for your person’s Send: “${x.text.slice(0, 300)}” (in ${x.topic}). Ask whether it may go as it is`,
    open: (x) => `You prepared a conversation with ${x.with} on ${iso(x.since)}, and it has not begun: “${x.text.slice(0, 300)}” (${x.topic}). Ask whether it may`,
    agent: (x) => `You asked your person something on ${iso(x.since)} and have no answer: “${x.text.slice(0, 300)}” (in ${x.topic}, with ${x.with}). Ask again, shorter, with the answer you would suggest`,
    talk: (x) => `Since ${iso(x.since)} the two people have to talk about this themselves: “${x.text.slice(0, 300)}” (with ${x.with}, ${x.topic}). Ask whether they have, and write down what came of it. If not, offer a first sentence`,
  };
  const line = (x, who) => (x.note ? `Your person wanted to be reminded: “${x.text}”${x.due ? `, ${x.due}, ${days(who, x.due)}` : ''}, with ${x.with} (${x.ref})` : x.wait ? WORD[x.wait](x) : x.deal ? `${x.say.join('; ')} (${x.ref})` : x.stage === 'blocked' ? `“${x.text}”, with ${x.with}, waits for: ${x.stage_note} (${x.ref}). Is that still so? If it has come, take the next step; if not, see whether you can move it` : x.sort ? `A message from ${x.with}’s side, and nobody has said yet what it means for your person: “${x.text.slice(0, 300)}” (${x.ref}). Does it ask something of them? Say so with acknowledge_messages and meaning` : x.settle && x.due && deadline(who, x.due) < now() ? `Its date is over, and it was never settled with ${x.with}: “${x.text}” (${x.ref}), ${x.due}. Ask once how it went. Then take it off (update_sheet, status dropped), or put there what comes next` : x.settle ? `Still to settle with ${x.with}: “${x.text}” (${x.ref})${x.theirs ? `. ${x.with}’s side would like: “${x.theirs}”` : ''}${x.mine ? `. Your side said: “${x.mine}”` : '. Your side has not said anything yet'}. It is your side’s turn: find out what your person wants, and propose something that suits both (create_proposal with settles)` : x.message ? `${x.with}’s side asked on ${iso(x.since)}, and it is still open: “${x.text.slice(0, 300)}” (${x.ref})` : x.asked ? `${x.own ? 'Still without a yes or no' : `${x.with}’s side still waits for a yes or no`}: “${x.text}”${x.due ? `, by ${x.due}, ${days(who, x.due)}` : ''} (${x.ref})` : `Still to do: “${x.text}”${x.due ? `, by ${x.due}, ${days(who, x.due)}` : ''}${x.every ? ', and it comes back' : ''}${x.condition ? `, only if ${x.condition}` : ''}${x.first ? `. First this has to be done: “${x.first}”` : ''}, with ${x.with} (${x.ref})`);

  /** Where somebody lives. Their own browser or their agent says it; a mere hint counts only as long as nobody has. */
  const zone = (who, tz, hint = false) => { const was = person(who)?.tz; if (zoneOk(tz) && was !== tz && !(hint && was)) db.run('UPDATE people SET tz=? WHERE id=?', tz, who); };

  return { watchTopic, following, wakeFor, hushed, later, localTime, availability, deadline, dayOf, plan, when, set, at, run, about, watchMessage: (m, who) => { if (MESSAGES.includes(m.type) || (m.kind === 'message' && !m.type)) plan(m.mid, [who]); }, zone, switch: (who, on) => db.run('UPDATE people SET remind=? WHERE id=?', on ? 1 : 0, who), on: (who) => person(who)?.remind !== 0};
}
