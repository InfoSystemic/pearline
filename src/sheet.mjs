// The Collaboration Sheet: what two people keep together, beside their conversations and beyond them. One for each connection. Both people see it, and so
// do all their agents; nothing else of either side is on it. Four kinds of entries:
//
//   agreement  Both people have said yes to exactly these words, each on their own page. No agent can write one. It stays when the conversation it came from
//              is gone. It changes only when both say yes to a new version, and it ends only when both end it. One person alone can say "I no longer stand
//              by this": then it is in question, for everybody to see, until the two have settled it. Earlier versions are kept.
//   settle     Still to settle: a question, and what each side would like. It is the agenda of the two agents: the side whose turn it is hears of it again. It is
//              settled when both people have said yes to a proposal that names it.
//   todo       Who does what, by when. Nobody can promise for the other side: what one side wants from the other is "asked" until that side takes it on.
//   note       Good to know: bookings, prices, and whatever has a day or a time without anybody having to do it: an appointment, a visit, swimming on Wednesdays.
//
// A change leaves as a message and follows the same rules (secrets, approval by the owner, nothing sent twice). It counts from the moment the message leaves.
import { sha, newId } from './db.mjs';
import { same, shared, within } from './guard.mjs';
import { makeMoney, tongue } from './money.mjs';
import { EVERY } from './remind.mjs';

const DAY = 86_400_000, FAR = 4_102_444_800_000, MAX = 300; // the year 2100: this conversation does not run out of time
const DOUBT = [1, 3, 7, 14, 30]; // days after which an agreement in question is brought up again
const KEPT = 365 * DAY; // what is done or over leaves the sheet after a year
const STAGES = ['progress', 'blocked', 'delegated'], EACH = { day: 'every day', workday: 'every working day', week: 'every week', '2_weeks': 'every two weeks', month: 'every month', quarter: 'every three months', year: 'every year' };
const EACH_TH = { day: 'ทุกวัน', workday: 'ทุกวันทำงาน', week: 'ทุกสัปดาห์', '2_weeks': 'ทุกสองสัปดาห์', month: 'ทุกเดือน', quarter: 'ทุกสามเดือน', year: 'ทุกปี' };

export function makeSheet({ db, now, act, need, text, optional, oneLine, pairOf, otherOf, calls, nameOf, defaults, topicOf, canWrite, write, humanOnly, trace, remind, gentle }) {
  const money = makeMoney({ db, now, need, optional, oneLine, dayOf: (who) => remind.dayOf(who, now()) });
  const raw = (pair, eid) => (typeof eid === 'string' && eid.length < 40 ? db.get('SELECT * FROM sheet WHERE eid=? AND pair_id=?', eid, pair) : null);
  const live = (pair) => db.all("SELECT * FROM sheet WHERE pair_id=? AND state='open' ORDER BY id", pair);
  // It was about one day, and that day is over everywhere on earth. What comes back is over after its last time.
  const over = (r) => (r.kind === 'agreement' ? !!r.due && Date.parse(r.due) + 2 * DAY < now() : r.kind === 'note' && !!r.due && Date.parse(extraOf(r).ends ?? nextOf(r)) + 2 * DAY < now());
  /** When something that is good to know happens: the next time, if it comes back. */
  const nextOf = (r) => { if (r.kind !== 'note' || !r.due || remind.deadline(r.made_by, r.due) >= now()) return r.due; const x = extraOf(r); return (x.every && remind.following(r.made_by, r.due, x)) || r.due; };
  const inForce = (pair) => live(pair).filter((r) => r.kind === 'agreement' && !over(r));
  function day(v) {
    const s = optional(v, 10, 'The date'); if (!s) return null;
    need(/^\d{4}-\d\d-\d\d$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString?.().startsWith(s), 'Write a date as year-month-day, for example 2027-05-04.'); return s;
  }
  // By when: a day, or a time with its zone. "Before midnight" is worth nothing without saying where.
  function moment(v) {
    const s = optional(v, 40, 'The date'); if (!s) return null; if (/^\d{4}-\d\d-\d\d$/.test(s)) return day(s); const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.exec(s);
    need(m && Number.isFinite(Date.parse(s)) && day(m[1]), 'Write a date as 2027-05-04, or with a time and its zone as 2027-05-04T23:59+07:00.'); return `${m[1]}T${m[2]}${m[3]}`;
  }
  const spoken = (due) => (due.length > 10 ? `${due.slice(0, 10)} ${due.slice(11, 16)} (${due.slice(16)})` : due);
  const extraOf = (r) => (r.extra ? JSON.parse(db.open(r.extra)) : {});
  // "Trip for Dad" and "A trip for Dad" are one heading: the one that is there already.
  const bare = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^(?:an?|the|our|my|your)\s+/, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const known = (pair, part) => { if (part) for (const r of db.all("SELECT part FROM sheet WHERE pair_id=? AND part IS NOT NULL AND state='open' ORDER BY id LIMIT 300", pair)) { const old = db.open(r.part); if (bare(old) === bare(part)) return old; } return part; };
  const headingOn = (pair) => (v) => { const s = optional(v, 60, 'The heading'); return s ? known(pair, s.replace(/\s+/g, ' ')) : null; };

  /** Everything on one sheet that has a date, for a calendar: what takes place, and what somebody has taken on. What comes back, for half a year ahead and at most sixty times. */
  function dates(p, me) {
    const out = [], to = now() + 183 * DAY; for (const r of live(p.id)) {
      if (!r.due || !['note', 'todo'].includes(r.kind) || over(r) || (r.kind === 'todo' && r.asked_by)) continue; const x = extraOf(r), who = r.who && r.who !== 'both' ? r.who : r.made_by ?? me, mine = r.kind === 'note' ? null : r.who === me ? 'me' : r.who === 'both' ? 'both' : r.who ? 'them' : null;
      for (let due = nextOf(r), n = 0; due && n < 60 && Date.parse(due) < to; n += 1) { out.push({ id: r.eid, text: db.open(r.body), due, ends: x.ends, todo: r.kind === 'todo', who: mine, at: r.changed_at }); due = x.every ? remind.following(who, due, x, remind.deadline(who, due)) : null; }
    }
    return out;
  }
  // Whose turn it is with something that is still to settle: whoever has not said anything yet, otherwise the side that did not speak last.
  // Whoever has raised it in a message has spoken with that: then it is the other one's turn.
  const turnOf = (r, people) => { const v = r.views ? JSON.parse(db.open(r.views)) : {}, by = r.mid ? db.get('SELECT person_id AS id FROM messages WHERE mid=?', r.mid)?.id : null, silent = people.filter((x) => !v[x] && x !== by); if (by && !v[by] && people.includes(by) && extraOf(r).unclear) return [by]; // what is unclear goes back to whoever wrote it
    return silent.length ? silent : people.filter((x) => x !== r.changed_by); };
  /** One entry as this side sees it: "me" is the person who looks, "them" the other one. */
  function show(r, me) {
    const side = (id) => (!id ? null : id === 'both' ? 'both' : id === me ? 'me' : 'them'), asked = r.kind === 'todo' && r.state === 'open' && !!r.asked_by, p = r.kind === 'settle' ? db.get('SELECT a,b FROM pairs WHERE id=?', r.pair_id) : null, views = r.views ? JSON.parse(db.open(r.views)) : {}, them = p && (p.a === me ? p.b : p.a), turn = p && r.state === 'open' ? turnOf(r, [p.a, p.b]) : [], x = extraOf(r);
    return {
      urgent: x.urgent || undefined, condition: x.condition, after: x.after, according_to: x.basis, how: x.how, replaces: x.instead, due_at: r.kind === 'agreement' ? undefined : remind.deadline(r.who && r.who !== 'both' ? r.who : me, nextOf(r)) ?? undefined, ...(r.kind === 'note' && r.due ? { every: x.every, repeat_until: x.until, ends: x.ends, ends_at: x.ends ? remind.deadline(me, x.ends) : undefined } : {}), source: r.mid ? { message_id: r.mid, item: r.item, text: x.source, inferred: !!x.inferred } : undefined, approved: x.approved ? { me: x.approved[me], them: Object.entries(x.approved).find(([k]) => k !== me)?.[1] } : undefined, review_on: x.review, ...(r.kind === 'agreement' ? { words: x.words, not_included: x.out, exceptions: x.except } : {}), money: x.money?.map((m) => ({ for: m.for, amount: m.amount, currency: m.currency, every: m.every, by: side(m.by), covers: m.covers, not: m.not, days: m.days, ...(m.count ? { counted: true, ...state(r, m, me) } : {}) })),
      ...(r.kind === 'todo' ? { stage: r.state === 'open' ? x.stage : undefined, stage_note: r.state === 'open' ? x.stage_note : undefined, outcome: x.outcome, every: x.every, repeat_until: x.until, last_done: x.last, rounds: x.rounds, due_from: !r.due ? undefined : r.taken_by === 'both' ? 'both' : x.due_by ? (x.due_by === me ? 'me' : 'them') : r.mid && x.inferred ? 'read' : r.made_by === me ? 'me' : 'them' } : {}),
      mid: r.mid ?? undefined, ...(p ? { my_view: views[me], their_view: views[them], waits_for: turn.length === 2 ? 'both' : turn.length ? side(turn[0]) : undefined, settled_by: r.state === 'done' ? r.root ?? undefined : undefined } : {}),
      id: r.eid, kind: r.kind, text: db.open(r.body), heading: r.part ? db.open(r.part) : undefined, who: r.kind === 'todo' ? side(r.who) : undefined, due: nextOf(r) ?? undefined,
      state: r.state !== 'open' ? r.state : over(r) ? 'past' : r.doubt_by ? 'in_question' : asked ? 'asked' : 'open', ...(asked ? { waits_for: r.asked_by === me ? 'them' : 'me' } : {}), questioned_by: r.state === 'open' && r.doubt_by ? side(r.doubt_by) : undefined,
      taken_by: r.taken_by ?? undefined, by: r.made_by ? side(r.made_by) : 'both', agent: r.made_agent ?? undefined, at: r.created_at, changed_at: r.changed_at, changed_by: r.changed_by ? side(r.changed_by) : 'both', changed_agent: r.changed_agent ?? undefined,
      reminds_at: ['todo', 'settle'].includes(r.kind) && r.state === 'open' ? remind.at(me, r.eid) ?? undefined : undefined, version: r.ver, topic_id: r.topic_id && db.get('SELECT 1 AS x FROM topics WHERE id=?', r.topic_id) ? r.topic_id : undefined, rev: r.rev,
    };
  }
  const state = (r, m, me) => { const x = money.state(r, m, me); return { ...x, entries: x.entries.map(({ by, ...e }) => ({ ...e, by: by === me ? 'me' : 'them' })) }; };
  const due1 = (x, y) => (x.due_at ?? Infinity) - (y.due_at ?? Infinity) || !!y.urgent - !!x.urgent || x.at - y.at;
  /** The whole sheet of one connection. With `past` also what is done, over or replaced, newest first. */
  function view(p, me, past = false) {
    const rows = live(p.id), all = rows.map((r) => show(r, me)), old = past ? [...rows.filter(over), ...db.all("SELECT * FROM sheet WHERE pair_id=? AND state<>'open' ORDER BY changed_at DESC, id DESC LIMIT 200", p.id)].map((r) => ({ ...show(r, me), root: r.root })) : [];
    const earlier = (r) => old.filter((o) => o.root && o.root === raw(p.id, r.id)?.root && o.state === 'replaced').map((o) => ({ version: o.version, text: o.text, from: o.at, until: o.changed_at }));
    return {
      connection_id: p.id, name: calls(p, me), open: p.state === 'open', version: p.sheet_rev, topic_id: p.sheet_topic ?? undefined,
      agreements: all.filter((e) => e.kind === 'agreement' && e.state !== 'past').map((e) => (past && e.version > 1 ? { ...e, earlier: earlier(e) } : e)), settle: all.filter((e) => e.kind === 'settle').sort(due1), todo: all.filter((e) => e.kind === 'todo').sort(due1).map((e) => (past && e.version > 1 ? { ...e, earlier: earlier(e) } : e)), notes: all.filter((e) => e.kind === 'note' && e.state !== 'past').sort((x, y) => (x.due_at ?? Infinity) - (y.due_at ?? Infinity) || x.at - y.at),
      ...(past ? { past: old.filter((e) => e.state !== 'replaced' && !(e.kind === 'settle' && e.state === 'done')).map(({ root, ...e }) => e) } : {}),
    };
  }
  /** Numbers only, without opening a single text. */
  function brief(p, me) {
    const c = { agreed: 0, settle: 0, my_turn: 0, todo: 0, mine: 0, asked_of_me: 0, notes: 0, in_question: 0 };
    for (const r of live(p.id)) {
      if (r.kind === 'note') c.notes += over(r) ? 0 : 1; else if (r.kind === 'settle') { c.settle += 1; if (turnOf(r, [p.a, p.b]).includes(me)) c.my_turn += 1; } else if (r.kind === 'agreement') { if (!over(r)) { c.agreed += 1; if (r.doubt_by) c.in_question += 1; } } else { c.todo += 1; if (r.who === me || r.who === 'both') c.mine += 1; if (r.asked_by && r.asked_by !== me) c.asked_of_me += 1; }
    }
    return { ...c, any: c.agreed + c.settle + c.todo + c.notes > 0, version: p.sheet_rev, topic_id: p.sheet_topic ?? undefined };
  }
  const asks = (p, me) => live(p.id).filter((r) => r.kind === 'todo' && r.asked_by && r.asked_by !== me).map((r) => show(r, me));
  /** Agreements that a new text may touch: the ones from the same conversation, and the ones that share a word with it. All of them, if there are few. */
  function touching(p, me, words, { topic = null, few = 0 } = {}) {
    const all = inForce(p.id); if (all.length <= few) return all.map((r) => show(r, me));
    return all.map((r) => ({ r, n: (r.topic_id && r.topic_id === topic ? 2 : 0) + shared(words, `${r.part ? db.open(r.part) : ''}\n${db.open(r.body)}`) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n).map((x) => show(x.r, me));
  }

  // Changes that were made without a conversation are told in one of their own. It never runs out, and nobody has to open it.
  function ownTopic(p, me) {
    const t = p.sheet_topic ? db.get('SELECT * FROM topics WHERE id=?', p.sheet_topic) : null;
    if (t) { const live1 = ['talking', 'suggested', 'people'].includes(t.state); if (!live1 || t.expires_at < FAR) db.run('UPDATE topics SET state=?, ended_at=NULL, expires_at=? WHERE id=?', live1 ? t.state : 'talking', FAR, t.id); return topicOf(t.id, me); } // what waits there for the yes of the two people goes on waiting
    const id = newId('t'), at = now(), other = otherOf(p, me);
    db.run("INSERT INTO topics(id,pair_id,starter,title,goal,state,created_at,updated_at,expires_at) VALUES(?,?,?,?,?,'talking',?,?,?)", id, p.id, me, db.seal('Collaboration Sheet'), db.seal('What we keep together: agreements, who does what, and what is good to know.'), at, at, FAR);
    for (const who of [me, other]) { const d = defaults(p, who); db.run('INSERT INTO sides(topic_id,person_id,free) VALUES(?,?,?)', id, who, d.free && d.starts ? 1 : 0); }
    db.run('UPDATE pairs SET sheet_topic=? WHERE id=?', id, p.id); return topicOf(id, me);
  }
  const opened = (id, me) => { const p = pairOf(id, me); need(p.state === 'open', p.state === 'closed' ? 'This connection was ended. The sheet can still be read, but nobody can change it.' : 'The sheet begins when the other person has joined. Until then, write it into the first conversation.', 409, 'not_connected'); return p; };
  const again = (t, me, key) => (key ? db.get('SELECT * FROM messages WHERE topic_id=? AND person_id=? AND idem=?', t.id, me, sha(key)) : null);

  /**
   * One side changes the sheet: several entries at once, new ones and existing ones. The other side reads what has changed as one message. Its agent is
   * woken only if something is asked of that side, or if something it had asked for is settled; everything else waits until it looks the next time.
   */
  function change(actor, input) {
    const me = actor.me, list = input.changes; need(Array.isArray(list) && list.length, 'Say what should change.'); need(list.length <= 30, 'At most 30 changes at once.'); gentle(actor, input, input.note, ...list.flatMap((c) => [c?.text, c?.view, c?.condition, c?.note, c?.basis, c?.heading, c?.spent?.what]));
    return act(() => {
      const p = opened(input.connection_id, me), other = otherOf(p, me), t = input.topic_id ? topicOf(input.topic_id, me) : ownTopic(p, me), key = optional(input.key, 200, 'The key') ?? undefined;
      need(t.pair_id === p.id, 'This conversation is with somebody else.', 409); canWrite(t);
      const said = again(t, me, key); if (said) return result(p, me, t, { m: said, held: said.state === 'held', again: true, hits: [] }, JSON.parse(db.open(said.more)).sheet ?? []);
      const I = nameOf(me), they = nameOf(other), by = (d) => (d ? `, by ${spoken(d)}` : ''), whom = (w) => ({ me: I, them: they, both: 'both' }[w] ?? 'nobody yet'), side = (id) => (!id ? null : id === 'both' ? 'both' : id === me ? 'me' : 'them');
      const ops = [], lines = [], parts = [], heading = headingOn(p.id), later = [], twins = [], near = [], marks = []; let loud = false, there = 0;
      // What else there is to say about an entry. Undefined: not mentioned. Empty: taken away.
      const further = (c) => { const x = {}; if (c.urgent !== undefined) x.urgent = c.urgent === true; if (c.condition !== undefined) x.condition = optional(c.condition, 300, 'The condition'); if (c.basis !== undefined) x.basis = optional(c.basis, 120, 'Who says so'); if (c.after !== undefined) { if (c.after) { need(raw(p.id, c.after), 'There is no such entry to wait for.', 404, 'not_found'); for (let at = c.after, n = 0; at && n < 60; n += 1) { need(at !== c.id, 'Then the two would wait for each other.', 409, 'circle'); const y = raw(p.id, at); at = y ? extraOf(y).after : null; } } x.after = c.after || null; } if (c.every !== undefined) { need(!c.every || EVERY.includes(c.every), 'Say how often it comes back: day, workday, week, 2_weeks, month, quarter or year.'); x.every = c.every || null; } if (c.until !== undefined) x.until = day(c.until); if (c.ends !== undefined) x.ends = day(c.ends); return x; };
      const on = (d) => (d ? `, on ${spoken(d)}` : ''), soon = (d) => { const t1 = d ? remind.deadline(me, d) : null; return !!t1 && t1 > now() && t1 < now() + 36 * 3_600_000; }; // a date within a day and a half does not wait until somebody looks
      const tail = (x) => `${x.ends ? ` to ${x.ends}` : ''}${x.every ? `, ${EACH[x.every]}${x.until ? ` until ${x.until}` : ''}` : ''}${x.urgent ? ' URGENT.' : ''}${x.condition ? ` Only if: ${x.condition}.` : ''}${x.after ? ` After: ${db.open(raw(p.id, x.after).body).slice(0, 80)}.` : ''}${x.basis ? ` According to ${x.basis}.` : ''}`;
      const origin = (c) => (c.mid ? { mid: c.mid, item: c.item ?? 1, source: c.source, inferred: c.inferred !== false, ...(c.unclear ? { unclear: true } : {}) } : {});
      // A new entry that takes the place of an older one. What the other side has promised, or both people have agreed on, counts until the new one is taken on.
      const instead = (c) => { if (!c.supersedes) return {}; const r = raw(p.id, c.supersedes); need(r && r.state === 'open' && r.kind !== 'agreement', r?.kind === 'agreement' ? 'An agreement changes only with a yes of both people: create_proposal with replaces_agreement.' : 'The entry this is meant to replace is not open anymore.', 409, 'changed'); return { supersedes: r.eid, wait: r.taken_by === 'both' || (r.taken_at && r.who !== me && r.who !== null) }; };
      const own = `Only ${calls(p, me)}’s side can take that on. Nobody can promise for somebody else: put it on the sheet with responsible "contact", and it is asked of them.`;
      const say = (line, part) => { lines.push(line); parts.push(part); };
      for (const c of list) {
        need(c && typeof c === 'object', 'Every change is an object.'); need(c.who === undefined || c.who === null || ['me', 'them', 'both'].includes(c.who), 'Unknown person.');
        if (!c.id) {
          need(['todo', 'note', 'settle'].includes(c.kind), 'Say what a new entry is: to_settle, to_do or good_to_know. Agreements come from a proposal that both people have said yes to.');
          if (c.kind === 'settle') {
            const body = text(c.text, 1000, 'The question to be settled'), part = heading(c.heading), due = moment(c.due), view = optional(c.view, 1000, 'What your side would like'), x = further(c), old = instead(c); need(!c.who && !c.state, 'Nobody does this alone: it is settled when both people say yes to a proposal that names it.');
            const twin = live(p.id).find((r) => r.kind === 'settle' && same(db.open(r.body), body)); if (twin) { there += 1; twins.push(twin.eid); continue; }
            for (const r of live(p.id)) if (r.kind === 'settle' && r.eid !== old.supersedes) { const t1 = db.open(r.body), n = Math.max(shared(body, t1), shared(t1, body)); if (n >= 2 && n * 2 >= Math.min(shared(t1, t1), shared(body, body))) near.push({ id: r.eid, text: t1, due: r.due }); } // the two may be talking about this already
            loud ||= !c.mid || !!view || !!c.unclear; /* their own question, put on the sheet, is no news for them */ ops.push({ id: newId('n'), add: true, kind: 'settle', text: body, part, who: null, due, state: 'open', x, ...old, ...origin(c), ...(view ? { view } : {}) }); say(`${c.unclear ? 'To clarify' : 'Still to settle'}: ${body}${by(due)}${tail(x)}${view ? `\n${I}: ${view}` : ''}`, part); continue;
          }
          need(!c.view, 'Only something that is still to settle has views.');
          const body = text(c.text, 1000, 'The text of the entry'), part = heading(c.heading), todo = c.kind === 'todo', who = todo ? c.who ?? null : null, due = moment(c.due), state = c.state ?? 'open', x = further(c), old = instead(c);
          need(todo || (!c.who && !c.state), 'Only a to-do has somebody who does it, and a status. Something that is good to know can have a day or a time: when it happens.'); need(!x.ends || (!todo && due && !x.every && x.ends >= due.slice(0, 10)), 'Only something that is good to know and takes several days has a last day, and it comes after the first.'); need(!x.every || due, 'Something that comes back needs its first date.'); need(['open', 'accepted', 'done'].includes(state), 'A new to-do is open, or done already.'); need(state !== 'accepted' || who === 'me', own, 403, 'not_yours');
          const open = live(p.id).filter((r) => r.kind === c.kind && r.eid !== old.supersedes), twin = open.find((r) => same(db.open(r.body), body) && side(r.who) === who && (r.due ?? null) === due); if (twin) { there += 1; twins.push(twin.eid); continue; } // both agents had the same idea, or somebody has asked twice
          if (todo || due) for (const r of open) { const t1 = db.open(r.body), n = shared(body, t1); if ((todo || r.due) && side(r.who) === who && ((n >= 2 && n >= shared(t1, t1) * 0.6) || (!todo && n >= 1 && nextOf(r).slice(0, 10) === due.slice(0, 10)))) near.push({ id: r.eid, text: t1, due: r.due }); } // it may be a new version of that one: only the agent can tell
          // What an agent puts on its own person's side without their word is asked of them as well. Then the agent has to go and ask.
          const yes = state === 'accepted' || !actor.agent, mine = todo && state !== 'done' && who === 'me' && !yes, ask = todo && state !== 'done' && (who === 'them' || who === 'both'); loud ||= ask;
          if (state === 'done') x.outcome = optional(c.note, 500, 'What came of it');
          ops.push({ id: newId('n'), add: true, kind: c.kind, text: body, part, who, due, state: state === 'done' ? 'done' : 'open', ask, x, ...old, ...origin(c), ...(mine ? { mine } : {}), ...(c.remind ? { remind: c.remind } : {}) });
          if (!todo && soon(due)) loud = true; say(!todo ? `Good to know: ${body}${on(due)}${tail(x)}` : state === 'done' ? `Done: ${body}${who ? ` (${whom(who)})` : ''}` : who === 'me' ? (mine ? `For ${I}, who has not said yes yet: ${body}${by(due)}${tail(x)}` : `${I} takes on: ${body}${by(due)}${tail(x)}`) : who === 'them' ? `Asked of ${they}: ${body}${by(due)}${tail(x)}` : who === 'both' ? `For both, asked of ${they} too: ${body}${by(due)}${tail(x)}` : `Open, nobody has it yet: ${body}${by(due)}${tail(x)}`, part); if (old.supersedes) { const t1 = db.open(raw(p.id, old.supersedes).body); lines[lines.length - 1] += old.wait ? `. Until that is taken on, this counts: ${t1}` : `. Instead of: ${t1}`; if (old.wait) loud = true; } continue;
        }
        const r = raw(p.id, c.id); need(r, 'There is no such entry on this sheet. Call read_sheet for the ids.', 404, 'not_found');
        if (r.kind === 'agreement' && c.spent) { // what counts towards it: this changes the number, not what was agreed
          need(r.state === 'open', 'This version was replaced. Call read_sheet for the one that counts now.', 409, 'changed'); need([c.text, c.heading, c.who, c.due, c.state, c.view].every((v) => v === undefined), 'An agreement changes only with a yes of both people. Here you can only write down what was spent.'); const rows = extraOf(r).money ?? [];
          if (c.spent.entry) { const y = money.settle(r, rows, c.spent, me, I); if (!y) { there += 1; twins.push(r.eid); continue; } loud ||= !!y.loud || y.mark !== undefined; if (y.mark !== undefined) marks.push({ for: y.key, over: y.over }); ops.push({ id: r.eid, set: y.set }); say(y.line, r.part ? db.open(r.part) : null); continue; }
          const x = money.spend(r, rows, c.spent, me, calls(p, me), ops.filter((o) => o.set?.spent).map((o) => ({ ...o.set.spent, root: raw(p.id, o.id).root ?? o.id }))); loud ||= x.mark !== undefined; if (x.mark !== undefined) marks.push({ for: x.put.k, over: x.over }); ops.push({ id: r.eid, set: { spent: { ...x.put, sid: newId('s') } } }); say(x.line, r.part ? db.open(r.part) : null); continue;
        }
        need(r.kind !== 'agreement', 'Both people have agreed on this, so only both can change it. Propose the new version with create_proposal and replaces_agreement; it counts when both have said yes.', 409, 'agreement');
        need(!['replaced', 'ended'].includes(r.state) && (r.kind !== 'settle' || r.state !== 'done'), r.kind === 'settle' ? 'This is settled already: see the agreements.' : 'This entry is not on the sheet anymore.', 409, 'changed');
        need(input.version === undefined || r.rev <= input.version || r.changed_by === me, `${calls(p, me)}’s side has changed this entry since you read it. Look at it again, then decide.`, 409, 'changed', { entry_id: r.eid, text: db.open(r.body), version: p.sheet_rev });
        const before = { text: db.open(r.body), part: r.part ? db.open(r.part) : null, who: side(r.who), due: r.due ?? null }, set = {}, todo = r.kind === 'todo', theirs = r.made_by !== me; // asked for by the other side, or agreed by both
        if (c.text !== undefined) { const v = text(c.text, 1000, 'The text of the entry'); if (v !== before.text) set.text = v; }
        if (c.heading !== undefined) { const v = heading(c.heading); if (v !== before.part) set.part = v; }
        if (todo && c.who !== undefined && (c.who ?? null) !== before.who) set.who = c.who ?? null;
        if ((todo || r.kind === 'note') && c.due !== undefined) { const v = moment(c.due); if (v !== before.due) set.due = v; }
        const now1 = { ...before, ...set }, terms = 'text' in set || 'who' in set || 'due' in set, was1 = extraOf(r), x = Object.fromEntries(Object.entries(further(c)).filter(([k, v]) => (v || null) !== (was1[k] || null))); if (Object.keys(x).length) set.x = x;
        need(!x.every || now1.due, 'Something that comes back needs its first date.');
        need(!(todo && (terms || 'every' in x || 'until' in x) && r.taken_by === 'both' && r.state === 'open'), 'Both people have agreed on this, so it is not overwritten. Add the new version as a new entry with supersedes; the old one counts until the other side has taken the new one on.', 409, 'agreement');
        if (r.kind === 'settle') {
          need(!c.who, 'Nobody does this alone.'); need([undefined, 'dropped', 'open'].includes(c.state), 'This is settled when both people have said yes: create_proposal with settles. Use dropped if it does not matter anymore.');
          const view = c.view === undefined ? undefined : text(c.view, 1000, 'What your side would like'); if (c.due !== undefined) { const v = moment(c.due); if (v !== before.due) set.due = v; } const was = (r.views ? JSON.parse(db.open(r.views)) : {})[me]; if (view !== undefined && view !== was) set.view = view; if (c.state && c.state !== r.state) set.state = c.state;
          if (c.remind) later.push([r.eid, c.remind]); if (!Object.keys(set).length) { if (!c.remind) there += 1; continue; } loud ||= !!set.view || set.state === 'open';
          const q = set.text ?? before.text; ops.push({ id: r.eid, set }); say(set.state === 'dropped' ? `Does not have to be settled anymore: ${q}` : set.view ? `Still to settle: ${q}\n${I}: ${set.view}` : `Still to settle, changed: ${q}${by('due' in set ? set.due : before.due)}`, 'part' in set ? set.part : before.part); continue;
        }
        need(c.view === undefined, 'Only something that is still to settle has views.');
        if (!todo) { need(!c.who, 'Only a to-do has somebody who does it.'); need(!x.ends || (now1.due && !was1.every && !x.every && x.ends >= now1.due.slice(0, 10)), 'The last day comes after the first, and only if it does not come back.'); if (soon(before.due) || soon(now1.due)) loud ||= 'due' in set || 'text' in set || c.state === 'dropped'; need([undefined, 'dropped', 'open'].includes(c.state), 'Something that is good to know is just there. Use dropped to take it off.'); } else need([undefined, 'accepted', 'declined', 'done', 'dropped', 'open', ...STAGES].includes(c.state), 'The status is accepted, in_progress, blocked, delegated, done, declined, dropped or open.'); const word = optional(c.note, 500, 'The note');
        let line = null;
        if (c.state === 'accepted') {
          need(now1.who !== 'them', own, 403, 'not_yours'); if (!now1.who) set.who = now1.who = 'me';
          if (r.state !== 'open' || r.asked_by === other || 'who' in set || terms) { set.taken = true; if (r.state !== 'open') set.state = 'open'; line = `${I} takes on: ${now1.text}${by(now1.due)}`; }
        } else if (c.state === 'declined') { need(now1.who !== 'them', `That is for ${calls(p, me)} to say. If your person does not need it anymore, use dropped.`, 403, 'not_yours'); if (r.state === 'open') { set.state = 'dropped'; set.how = 'declined'; loud = true; line = `Not taken on by ${I}: ${now1.text}`; } } else if (c.state === 'done') { if (r.state !== 'done') { const again = was1.every && r.due ? remind.following(r.who && r.who !== 'both' ? r.who : me, r.due, was1) : null; if (again) set.round = true; else set.state = 'done'; if (word) set.outcome = word; loud ||= theirs && now1.who !== 'them'; line = `Done${again ? ' for this time' : ''}: ${now1.text}${word ? `. What came of it: ${word}` : ''}${again ? `. Next: ${spoken(again)}` : ''}`; } }
        else if (STAGES.includes(c.state)) { // on the way: somebody has begun, it waits for something, or somebody else does it
          need(now1.who !== 'them', own, 403, 'not_yours'); need(r.state === 'open', 'This is not open anymore. Use open first.', 409, 'changed'); need(c.state === 'progress' || word, c.state === 'blocked' ? 'Say in status_note what it waits for.' : 'Say in status_note who does it now.');
          if (was1.stage !== c.state || (was1.stage_note ?? null) !== (word ?? null)) { set.stage = c.state; set.stage_note = word; if (c.state !== 'blocked' && r.asked_by === other) set.taken = true; if (!now1.who) { set.who = now1.who = 'me'; set.taken = true; } loud ||= c.state === 'blocked' && theirs; line = { progress: `${I} is on it: ${now1.text}${word ? ` (${word})` : ''}`, blocked: `Waits for something: ${now1.text}. For what: ${word}`, delegated: `Somebody else does it for ${I}: ${now1.text}. Who: ${word}` }[c.state]; }
        } if (c.state === 'dropped') { if (r.state !== 'dropped') { set.state = 'dropped'; set.how = 'canceled'; loud ||= todo && (theirs || ['them', 'both'].includes(now1.who)); line = `${todo ? 'No longer needed' : 'Taken off'}: ${now1.text}`; } } else if (c.state === 'open' && r.state !== 'open') { set.state = 'open'; loud ||= ['them', 'both'].includes(now1.who); line = `Open again: ${now1.text}${todo ? ` (${whom(now1.who)}${by(now1.due)})` : ''}`; }
        if (todo && terms && (set.state ?? r.state) === 'open' && !set.taken) { // whoever changes what the other one is to do asks anew
          if (['them', 'both'].includes(now1.who)) { set.ask = true; loud = true; } else if (now1.who === 'me' && 'who' in set) set.taken = true; else if (!now1.who) set.free = true; else if (theirs && 'due' in set) loud = true;
        }
        if (c.remind) later.push([r.eid, c.remind]); // private: no word of it leaves
        if (!Object.keys(set).length) { if (!c.remind) there += 1; continue; }
        if (set.x?.urgent) loud = true; if (!line) line = `Changed: ${now1.text}${todo ? ` (${whom(now1.who)}${by(now1.due)})` : on(now1.due)}`; if ('text' in set) line += `. Before: ${before.text}${!todo && 'due' in set ? on(before.due) : ''}`; else if (!todo && 'due' in set) line += `. Before: ${before.due ? on(before.due).slice(2) : 'no date'}`; else if (!line.startsWith('Changed')) line += ''; else if ('due' in set || 'who' in set) line += `. Before: ${whom(before.who)}${by(before.due)}`; if (set.x) line += tail(set.x);
        ops.push({ id: r.eid, set }); say(line, now1.part);
      }
      const note = optional(input.note, 2000, 'The note'), put = () => { for (const [eid, at] of later) remind.set(me, eid, at); };
      if (!ops.length) { put(); return { ...result(p, me, t, null, [...later.map(([id]) => id), ...twins].map((id) => ({ id }))), again: !later.length, noted: later.length > 0, there, near }; }
      need(live(p.id).length + ops.filter((o) => o.add).length <= MAX, `There are ${MAX} entries on this sheet. Take off what is over.`, 409, 'full');
      const one = parts.every((x) => x === parts[0]) ? parts[0] : null, head = `Collaboration Sheet${one ? `, ${one}` : ''}:`, quiet = typeof input.notify === 'boolean' ? !input.notify : !(loud || note);
      const body = [note, `${head}\n${lines.map((l, i) => `${!one && parts[i] ? `[${parts[i]}] ` : ''}${l}`).join('\n')}`].filter(Boolean).join('\n\n');
      const r = write(t, actor, { kind: 'message', type: 'fyi', body, more: { sheet: ops, ...(quiet ? { quiet: true } : {}), ...(note ? { said: true } : {}) }, key }); if (!r.again) trace(me, actor, 'sheet', { contact: calls(p, me) }); if (!r.held) put();
      return { ...result(pairOf(p.id, me), me, t, r, [...ops, ...twins.map((id) => ({ id }))], quiet), near, marks: r.held ? [] : marks };
    });
  }
  const result = (p, me, t, r, ops, quiet = false) => ({ held: !!r?.held, why: r?.why, hits: r?.hits ?? [], again: r?.again || undefined, message_id: r?.m.mid, topic_id: t.id, quiet, entries: ops.map((o) => raw(p.id, o.id)).filter(Boolean).map((x) => show(x, me)), version: db.get('SELECT sheet_rev AS n FROM pairs WHERE id=?', p.id).n });
  const turn = (pair) => db.get('UPDATE pairs SET sheet_rev=sheet_rev+1 WHERE id=? RETURNING sheet_rev AS n', pair).n;

  /** The message with the change has left: now it counts. Called for every such message, in the same transaction. */
  function apply(t, m, ops) {
    const me = m.person_id, id = (w) => (w === 'me' ? me : w === 'them' ? t.other : w === 'both' ? 'both' : null), how = m.agent_name ? 'agent' : 'person', at = now(), rev = turn(t.pair_id);
    const pack = (x) => { const y = Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null && v !== undefined && v !== false && v !== '')); return Object.keys(y).length ? db.seal(JSON.stringify(y)) : null; };
    const over1 = (old, eid) => { db.run("UPDATE sheet SET state='replaced', extra=?, root=COALESCE(root,eid), changed_by=?, changed_agent=?, changed_at=?, rev=? WHERE id=?", pack({ ...extraOf(old), how: 'superseded' }), me, m.agent_name, at, rev, old.id); remind.plan(old.eid, [me, t.other]); if (old.mid) db.run("UPDATE messages SET point='aside' WHERE mid=? AND type='request'", old.mid); };
    for (const o of ops) {
      if (o.add) {
        const old = o.supersedes ? raw(t.pair_id, o.supersedes) : null, wait = old?.state === 'open' && o.wait && !(o.who === 'me' && !o.mine); let item = o.item ?? null; while (o.mid && db.get('SELECT 1 AS x FROM sheet WHERE mid=? AND item=?', o.mid, item)) item += 1;
        db.run('INSERT OR IGNORE INTO sheet(eid,pair_id,kind,part,body,who,due,state,asked_by,taken_at,taken_by,topic_id,made_by,made_agent,changed_by,changed_agent,created_at,changed_at,rev,views,mid,item,extra,root,ver) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          o.id, t.pair_id, o.kind, o.part ? db.seal(o.part) : null, db.seal(o.text), id(o.who), o.due, o.state, o.ask ? me : o.mine ? t.other : null, o.who === 'me' && !o.mine ? at : null, o.who === 'me' && !o.mine ? how : null, t.id, me, m.agent_name, me, m.agent_name, at, at, rev, o.view ? db.seal(JSON.stringify({ [me]: o.view })) : null, o.mid ?? null, item, pack({ ...(o.x ?? {}), anchor: o.x?.every ? Number(o.due.slice(8, 10)) : undefined, source: o.source, unclear: o.unclear, inferred: o.mid ? o.inferred : undefined, instead: wait ? old.eid : undefined }), old ? old.root ?? old.eid : null, old ? old.ver + 1 : 1); if (old?.state === 'open' && !wait) over1(old, o.id); if (o.kind === 'note' && o.remind) remind.set(me, o.id, o.remind); if (o.kind === 'settle') remind.plan(o.id, [me, t.other]); if (o.kind === 'todo') { remind.plan(o.id, [me, t.other]); if (o.remind && ['me', 'both'].includes(o.who)) remind.set(me, o.id, o.remind); } continue;
      }
      const r = raw(t.pair_id, o.id), s = o.set; if (!r) continue;
      if (s.spent || s.arrived || s.void || s.agreed || s.became || s.disputed) { // it counts for the agreement in every version, also if a new one was agreed on while this was waiting
        const root = r.root ?? r.eid; if (s.spent) money.put(s.spent.sid, root, t.pair_id, s.spent, m); else money.apply(root, s, me);
        const live1 = db.get("SELECT eid FROM sheet WHERE pair_id=? AND COALESCE(root,eid)=? AND state='open' AND kind='agreement'", t.pair_id, root); if (live1) { db.run('UPDATE sheet SET rev=? WHERE eid=?', rev, live1.eid); remind.plan(live1.eid, [me, t.other]); } continue;
      }
      if (['replaced', 'ended'].includes(r.state)) continue;
      if (r.kind === 'agreement') { // only the people themselves, see stand()
        if (m.agent_name) continue;
        if (s.stand === true) db.run('UPDATE sheet SET doubt_by=NULL, doubt_at=NULL, changed_at=?, rev=? WHERE id=?', at, rev, r.id); else if (r.doubt_by && r.doubt_by !== me) db.run("UPDATE sheet SET state='ended', changed_by=NULL, changed_agent=NULL, changed_at=?, rev=? WHERE id=?", at, rev, r.id); else db.run('UPDATE sheet SET doubt_by=?, doubt_at=?, changed_at=?, rev=? WHERE id=?', me, at, at, rev, r.id);
        remind.plan(r.eid, [me, t.other]); continue;
      }
      if (r.kind === 'settle') {
        if (r.state === 'done') continue; const views = { ...(r.views ? JSON.parse(db.open(r.views)) : {}), ...(s.view ? { [me]: s.view } : {}) };
        db.run('UPDATE sheet SET body=?, part=?, due=?, state=?, views=?, changed_by=?, changed_agent=?, changed_at=?, rev=? WHERE id=?', 'text' in s ? db.seal(s.text) : r.body, 'part' in s ? (s.part ? db.seal(s.part) : null) : r.part, 'due' in s ? s.due : r.due, s.state ?? r.state, Object.keys(views).length ? db.seal(JSON.stringify(views)) : null, me, m.agent_name, at, rev, r.id); if (s.x || s.how || s.state) db.run('UPDATE sheet SET extra=? WHERE id=?', pack({ ...extraOf(r), ...(s.x ?? {}), how: s.state === 'open' ? null : s.how ?? extraOf(r).how }), r.id); remind.plan(r.eid, [me, t.other]); continue;
      }
      if (Object.keys(s).every((k) => k === 'part')) { db.run('UPDATE sheet SET part=?, rev=? WHERE id=?', s.part ? db.seal(s.part) : null, rev, r.id); continue; } // only filed somewhere else: nothing starts anew
      const who = 'who' in s ? id(s.who) : r.who, was = extraOf(r), next = s.round ? remind.following(who && who !== 'both' ? who : me, r.due, was) : null, end = s.round && !next ? 'done' : s.state;
      db.run('UPDATE sheet SET body=?, part=?, who=?, due=?, state=?, asked_by=?, taken_at=?, taken_by=?, changed_by=?, changed_agent=?, changed_at=?, rev=? WHERE id=?', 'text' in s ? db.seal(s.text) : r.body, 'part' in s ? (s.part ? db.seal(s.part) : null) : r.part, who, next ?? ('due' in s ? s.due : r.due), end ?? r.state,
        s.ask ? me : s.taken || s.free ? null : r.asked_by, s.taken ? at : s.ask || s.free ? null : r.taken_at, s.taken ? how : s.ask || s.free ? null : r.taken_by, me, m.agent_name, at, rev, r.id);
      { const x = was, old = s.taken && x.instead ? raw(t.pair_id, x.instead) : null, fresh = end || s.round || s.taken; db.run('UPDATE sheet SET extra=? WHERE id=?', pack({ ...x, ...(s.x ?? {}), instead: old ? null : x.instead, how: end && end !== 'dropped' ? null : s.how ?? x.how, stage: s.stage ?? (fresh ? null : x.stage), stage_note: s.stage ? s.stage_note : fresh ? null : x.stage_note, outcome: s.outcome ?? (end === 'open' || s.round ? null : x.outcome), ...(s.round ? { last: at, rounds: (x.rounds ?? 0) + 1 } : {}), ...('due' in s ? { due_by: me, anchor: s.due ? Number(s.due.slice(8, 10)) : null } : {}) }), r.id); if (old?.state === 'open') over1(old, r.eid); }
      if (r.kind === 'todo') { remind.plan(r.eid, [me, t.other]); if (r.mid && end) db.run("UPDATE messages SET point=? WHERE mid=? AND type='request'", { done: 'done', dropped: 'aside', open: 'open' }[end], r.mid); } // the request in the conversation says the same
    }
  }

  /** A request is a to-do for the other side, from the moment it is sent: asked, until they take it on. Nobody has to remember to write it down. */
  function fromRequest(t, m, corrected = null) {
    const me = m.person_id, other = t.other, more = m.more ? JSON.parse(db.open(m.more)) : {}, due = (() => { try { return moment(more.due); } catch { return null; } })(), extra = db.seal(JSON.stringify({ ...(m.urgent ? { urgent: true } : {}), source: db.open(m.body).slice(0, 1000) })), body = `${db.open(m.body)}${more.due && !due ? ` (by ${more.due})` : ''}`, at = now(), rev = turn(t.pair_id);
    const old = corrected ? db.get("SELECT * FROM sheet WHERE mid=? AND state='open'", corrected.mid) : null;
    if (old) { db.run('UPDATE sheet SET extra=?, body=?, due=?, mid=?, asked_by=?, taken_at=NULL, taken_by=NULL, changed_by=?, changed_agent=?, changed_at=?, rev=? WHERE id=?', extra, db.seal(body), due ?? old.due, m.mid, me, me, m.agent_name, at, rev, old.id); remind.plan(old.eid, [other]); return; }
    if (live(t.pair_id).some((r) => r.kind === 'todo' && r.who === other && (r.due ?? null) === due && same(db.open(r.body), body))) { db.run('UPDATE messages SET point=NULL WHERE id=?', m.id); return; } // asked twice: it stands there once
    const eid = newId('n'), part = isSheet(t) ? null : known(t.pair_id, db.open(t.title).slice(0, 60)); db.run("INSERT INTO sheet(eid,pair_id,kind,part,body,who,due,state,asked_by,topic_id,extra,mid,item,made_by,made_agent,changed_by,changed_agent,created_at,changed_at,rev) VALUES(?,?,'todo',?,?,?,?,'open',?,?,?,?,1,?,?,?,?,?,?,?)", eid, t.pair_id, part ? db.seal(part) : null, db.seal(body), other, due, me, t.id, extra, m.mid, me, m.agent_name, me, m.agent_name, at, at, rev); remind.plan(eid, [other]);
  }
  /** Somebody has said in the conversation what became of a request. The sheet says the same. */
  function follow(mid, how, by, agent) { const r = db.get("SELECT * FROM sheet WHERE mid=? AND kind='todo'", mid), state = { done: 'done', aside: 'dropped', open: 'open' }[how]; if (!r || r.state === state) return; const x = extraOf(r), next = state === 'done' && x.every && r.due ? remind.following(r.who && r.who !== 'both' ? r.who : by, r.due, x) : null; db.run('UPDATE sheet SET state=?, due=?, extra=?, changed_by=?, changed_agent=?, changed_at=?, rev=? WHERE id=?', next ? 'open' : state, next ?? r.due, Object.keys(x).length ? db.seal(JSON.stringify({ ...x, stage: undefined, stage_note: undefined, ...(next ? { last: now(), rounds: (x.rounds ?? 0) + 1 } : {}) })) : null, by, agent, now(), turn(r.pair_id), r.id); const p = db.get('SELECT a,b FROM pairs WHERE id=?', r.pair_id); remind.plan(r.eid, [p.a, p.b]); }

  // ---- Agreements ------------------------------------------------------------------------------------------------
  /** What comes with a proposal: who does what if both say yes, until when it counts, and which agreement it would take the place of. All of it is in the text that both people see. */
  function terms(t, me, input) {
    const old = input.replaces ? raw(t.pair_id, input.replaces) : null, open = input.settles ? raw(t.pair_id, input.settles) : null, until = day(input.until), review = day(input.review_on), except = optional(input.exceptions, 500, 'The exceptions'), out = optional(input.not_included, 500, 'What is not included'), rows = money.read(input.money ?? []);
    need(!input.settles || (open?.kind === 'settle' && open.state === 'open'), 'There is nothing with this id that is still to settle. Call read_sheet for the ids.', 404, 'not_found');
    need(!input.replaces || (old?.kind === 'agreement' && old.state === 'open'), 'There is no such agreement on the sheet. Call read_sheet for the ids.', 404, 'not_found'); need(!review || review > remind.dayOf(me, now()), 'The day on which both look at it again has to come first.');
    const todo = (input.todo ?? []).map((x) => { const due = moment(x.due); need(!x.every || (EVERY.includes(x.every) && due), 'Something that comes back needs its first date, and how often: day, workday, week, 2_weeks, month, quarter or year.'); return { text: text(x.text, 1000, 'The text of the to-do'), who: x.who ?? null, due, every: x.every || undefined, until: day(x.until) ?? undefined, from: x.supersedes || undefined }; }), old1 = new Map(), name1 = (w) => ({ me, them: t.other, both: 'both' }[w]), list = live(t.pair_id).filter((r) => r.kind === 'todo');
    // What was asked for, and is now to be promised by both, stays one entry. Which one it is, the agent says; or every word of it is in the new text.
    for (const x of todo) if (x.from) { const r = list.find((y) => y.eid === x.from || y.mid === x.from); need(r, 'The request or to-do that this is meant to take the place of is not open anymore. Call read_sheet for the ids, or leave supersedes out.', 404, 'not_found'); need(!old1.has(r.eid), 'Two to-dos cannot take the place of the same one.'); old1.set(r.eid, r); x.from = r.eid; x.due ??= r.due; }
    for (const x of todo) if (!x.from && x.who) { const like = list.filter((r) => r.topic_id === t.id && r.taken_by !== 'both' && r.who === name1(x.who) && !old1.has(r.eid) && within(db.open(r.body), x.text, x.who === 'both' || t.other === '?' ? '' : nameOf(name1(x.who)))); if (like.length === 1) { old1.set(like[0].eid, like[0]); x.from = like[0].eid; x.due ??= like[0].due; } }
    need(todo.length <= 20, 'At most 20 to-dos in one proposal.'); need(todo.every((x) => ['me', 'them', 'both'].includes(x.who)), 'Say who does it: your_side, contact or both.');
    if (!until && !todo.length && !old && !open && !review && !except && !out && !rows.length) return null;
    const I = nameOf(me), they = t.other === '?' ? t.otherName : nameOf(t.other), body = String(input.text ?? ''), L = tongue(body), thai = L !== tongue(''), each = (e) => (e ? `${thai ? ' ' : ', '}${(thai ? EACH_TH : EACH)[e]}` : '');
    const words = [money.words(rows, I, they, body), out ? `${L.out}: ${out}` : null, except ? `${L.except}: ${except}` : null].filter(Boolean).join('\n\n') || null;
    const lines = [open ? `${L.settles}: “${db.open(open.body)}”` : null, words, todo.length ? `${L.what}\n${todo.map((x) => `- ${{ me: I, them: they, both: L.Both }[x.who]}: ${x.text}${x.due ? L.due(spoken(x.due)) : ''}${each(x.every)}${x.until ? L.due(x.until).replace(/^, by/, ' until') : ''}${x.from && !within(db.open(old1.get(x.from).body), x.text) ? ` (${L.instead}: “${db.open(old1.get(x.from).body).slice(0, 300)}”)` : ''}`).join('\n')}` : null, until ? L.until(until) : null, review ? L.review(review) : null, old ? `${L.before}: “${db.open(old.body)}”` : null];
    return { deal: { text: null, todo, until, replaces: old?.eid ?? null, settles: open?.eid ?? null, review, terms: words, out, except, ...(rows.length ? { money: rows } : {}) }, add: lines.filter(Boolean).join('\n\n') };
  }
  /** Both people have said yes. Now it is an agreement, and what each of them does in it is promised by both. */
  function agree(t, row) {
    const more = row.more ? JSON.parse(db.open(row.more)) : {}, deal = more.deal ?? {}, at = now(), rev = turn(t.pair_id), id = (w) => (w === 'me' ? row.person_id : w === 'them' ? otherOf(t.pair, row.person_id) : 'both'), words = deal.text ? [deal.text, deal.terms].filter(Boolean).join('\n\n') : db.open(row.body), title = db.open(t.title), part = words.toLowerCase().startsWith(title.toLowerCase().replace(/…$/, '')) ? null : known(t.pair_id, title.slice(0, 60));
    const same = inForce(t.pair_id).find((r) => r.topic_id === t.id && db.open(r.body) === words), old = deal.replaces ? raw(t.pair_id, deal.replaces) : same; if (same && !deal.replaces) return same.eid;
    const asked = deal.settles ? raw(t.pair_id, deal.settles) : null, under = asked ? asked.part : part ? db.seal(part) : null;
    const eid = newId('n'), from = old && ['open', 'ended'].includes(old.state) ? old : null;
    db.run("INSERT INTO sheet(eid,pair_id,kind,part,body,due,state,topic_id,root,ver,created_at,changed_at,rev,extra) VALUES(?,?,'agreement',?,?,?,'open',?,?,?,?,?,?,?)", eid, t.pair_id, from?.part ?? under, db.seal(words), deal.until ?? null, t.id, from?.root ?? eid, (from?.ver ?? 0) + 1, at, at, rev, db.seal(JSON.stringify({ approved: Object.fromEntries(db.all('SELECT person_id, voted_at FROM sides WHERE topic_id=?', t.id).map((x) => [x.person_id, x.voted_at ?? at])), ...(deal.review ? { review: deal.review } : {}), ...(deal.terms ? { words: deal.text, out: deal.out ?? undefined, except: deal.except ?? undefined } : {}), ...(deal.money ? { money: deal.money.map((m) => ({ ...m, by: id(m.by) })) } : {}) })));
    if (from) db.run("UPDATE sheet SET state='replaced', doubt_by=NULL, changed_by=NULL, changed_agent=NULL, changed_at=?, rev=? WHERE id=?", at, rev, from.id);
    const open = asked; if (open?.kind === 'settle' && open.state === 'open') { db.run("UPDATE sheet SET state='done', root=?, changed_by=NULL, changed_agent=NULL, changed_at=?, rev=? WHERE id=?", eid, at, rev, open.id); remind.plan(open.eid, [row.person_id, otherOf(t.pair, row.person_id)]); }
    for (const e of [eid, from?.eid].filter(Boolean)) remind.plan(e, [row.person_id, otherOf(t.pair, row.person_id)]); // the day to look at it again, and what it counts; the version before has nothing to say anymore
    for (const x of deal.todo ?? []) {
      const todo = newId('n'), more1 = x.every ? { every: x.every, until: x.until, anchor: Number(x.due.slice(8, 10)) } : null, was = x.from ? raw(t.pair_id, x.from) : null;
      // It was asked for, and now both have promised it: the same entry goes on, with the words both said yes to.
      if (was?.state === 'open') { const y = { ...extraOf(was), stage: undefined, stage_note: undefined, instead: undefined, ...(more1 ?? {}) }; db.run("UPDATE sheet SET part=?, body=?, who=?, due=?, asked_by=NULL, taken_at=?, taken_by='both', topic_id=?, changed_by=NULL, changed_agent=NULL, changed_at=?, rev=?, extra=? WHERE id=?", was.part ?? from?.part ?? under, db.seal(x.text), id(x.who), x.due, at, t.id, at, rev, Object.values(y).some((v) => v !== undefined) ? db.seal(JSON.stringify(y)) : null, was.id); remind.plan(was.eid, [row.person_id, otherOf(t.pair, row.person_id)]); continue; }
      db.run("INSERT INTO sheet(eid,pair_id,kind,part,body,who,due,state,taken_at,taken_by,topic_id,created_at,changed_at,rev,extra) VALUES(?,?,'todo',?,?,?,?,'open',?,'both',?,?,?,?,?)", todo, t.pair_id, from?.part ?? under, db.seal(x.text), id(x.who), x.due, at, t.id, at, at, rev, more1 ? db.seal(JSON.stringify(more1)) : null); remind.plan(todo, [row.person_id, otherOf(t.pair, row.person_id)]);
    }
    return eid;
  }
  /** One person, in person: "I no longer stand by this", or "I do again". It ends when the other one says the same. */
  function stand(actor, input) {
    humanOnly(actor);
    return act(() => {
      const me = actor.me, p = opened(input.connection_id, me), r = raw(p.id, input.entry_id), yes = input.yes === true; need(r?.kind === 'agreement' && r.state === 'open', 'This agreement is not on the sheet anymore.', 409, 'changed');
      if (yes ? r.doubt_by !== me : r.doubt_by === me) return view(p, me, true);
      const words = db.open(r.body), line = yes ? `${nameOf(me)} stands by this again: ${words}` : r.doubt_by ? `Both have ended this agreement: ${words}` : `${nameOf(me)} no longer stands by this agreement: ${words}\nIt is in question until both people agree on a new version, or both end it.`;
      write(ownTopic(p, me), actor, { kind: 'message', type: 'fyi', body: `Collaboration Sheet:\n${line}`, more: { sheet: [{ id: r.eid, set: { stand: yes } }] } }); trace(me, actor, yes ? 'stands' : 'doubts', { contact: calls(p, me) });
      return view(pairOf(p.id, me), me, true);
    });
  }
  /** What an agreement has to say by itself today, to this person: the day to look at it again has come, or an amount it counts. And on which days it will again. */
  function watch(r, who, other) {
    const x = extraOf(r), today = remind.dayOf(who, now()), late = x.review ? Math.round((Date.parse(today) - Date.parse(x.review)) / DAY) : null, w = x.money && !over(r) ? money.watch(r, x.money, who, other) : { say: [], days: [] };
    // One of the two no longer stands by it. It is for the other one to answer: a new version, or an end.
    if (r.doubt_by && r.doubt_by !== who) { const gone = Math.round((Date.parse(today) - Date.parse(remind.dayOf(who, r.doubt_at))) / DAY); for (const n of DOUBT) { if (n > gone) w.days.push(new Date(Date.parse(today) + (n - gone) * DAY).toISOString().slice(0, 10)); else if (gone - n <= 1) w.say.push(`${other} no longer stands by this agreement, since ${remind.dayOf(who, r.doubt_at)}: “${db.open(r.body).slice(0, 400)}”. Ask what would work for both now, and propose that as a new version (create_proposal with replaces_agreement). If ${nameOf(who)} does not want it anymore either, they end it on their sheet page`); } w.say = [...new Set(w.say)]; }
    if (late !== null && late < 0) w.days.push(x.review); if (late !== null && late >= 0 && late <= 3) w.say.unshift(`${other} and ${nameOf(who)} wanted to look at this again ${late ? `on ${x.review}` : 'today'}: “${db.open(r.body).slice(0, 400)}”. Ask whether it still fits. If not, propose a new version (create_proposal with replaces_agreement)`);
    return w;
  }
  /** What is still to settle, for the agents: the question and what each side has said about it. */
  const agenda = (p, me) => live(p.id).filter((r) => r.kind === 'settle').map((r) => show(r, me));
  /** Something that is done or over disappears for both, before its year is up. */
  function forget(actor, input) {
    humanOnly(actor);
    return act((tell) => {
      const p = pairOf(input.connection_id, actor.me), r = raw(p.id, input.entry_id); need(r && (r.state !== 'open' || over(r)), 'Only what is done or over can be deleted.', 409);
      db.run('DELETE FROM sheet WHERE id=? OR (root IS NOT NULL AND root=? AND state=?)', r.id, r.root ?? '', 'replaced'); for (const who of [actor.me, otherOf(p, actor.me)]) tell(who, 'people');
      return view(p, actor.me, true);
    });
  }
  const sweep = () => { money.sweep();
    for (const r of db.all("SELECT * FROM sheet WHERE kind='note' AND state='open' AND due<?", new Date(now() + DAY).toISOString().slice(0, 10))) { const next = nextOf(r); if (next !== r.due) db.run('UPDATE sheet SET due=? WHERE id=?', next, r.id); } // what comes back stands at its next time
    db.run("DELETE FROM sheet WHERE (state<>'open' AND changed_at<?) OR (kind IN ('agreement','note') AND due IS NOT NULL AND due<?)", now() - KEPT, new Date(now() - KEPT).toISOString().slice(0, 10)); };
  const isSheet = (t) => t.pair.sheet_topic === t.id;

  /** Entries get a name they belong to. That tells nobody anything new, so no message leaves and no reminder starts anew. */
  function file(p, ids, name) {
    const rev = turn(p.id); for (const id of ids) { const r = raw(p.id, id); need(r, 'There is no such entry on this sheet. Call read_sheet for the ids.', 404, 'not_found'); db.run('UPDATE sheet SET part=?, rev=? WHERE id=?', name ? db.seal(name) : null, rev, r.id); }
  }
  return { dates, file, known, money, watch, fromRequest, follow, view, brief, asks, agenda, turnOf, touching, change, apply, terms, agree, stand, forget, sweep, isSheet, inForce: (p, me) => inForce(p.id).map((r) => show(r, me)) };
}
