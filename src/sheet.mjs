// The Collaboration Sheet: what two people keep together, beside their conversations and beyond them. One for each connection. Both people see it, and so
// do all their agents; nothing else of either side is on it. Four kinds of entries:
//
//   agreement  Both people have said yes to exactly these words, each on their own page. No agent can write one. It stays when the conversation it came from
//              is gone. It changes only when both say yes to a new version, and it ends only when both end it. One person alone can say "I no longer stand
//              by this": then it is in question, for everybody to see, until the two have settled it. Earlier versions are kept.
//   settle     Still to settle: a question, and what each side would like. It is the agenda of the two agents: the side whose turn it is hears of it again. It is
//              settled when both people have said yes to a proposal that names it.
//   todo       Who does what, by when. Nobody can promise for the other side: what one side wants from the other is "asked" until that side takes it on.
//   note       Good to know: dates, bookings, prices.
//
// A change leaves as a message and follows the same rules (secrets, approval by the owner, nothing sent twice). It counts from the moment the message leaves.
import { sha, newId } from './db.mjs';
import { shared } from './guard.mjs';

const DAY = 86_400_000, FAR = 4_102_444_800_000, MAX = 300; // the year 2100: this conversation does not run out of time
const KEPT = 365 * DAY; // what is done or over leaves the sheet after a year

export function makeSheet({ db, now, act, need, text, optional, oneLine, pairOf, otherOf, calls, nameOf, defaults, topicOf, canWrite, write, humanOnly, trace, remind }) {
  const raw = (pair, eid) => (typeof eid === 'string' && eid.length < 40 ? db.get('SELECT * FROM sheet WHERE eid=? AND pair_id=?', eid, pair) : null);
  const live = (pair) => db.all("SELECT * FROM sheet WHERE pair_id=? AND state='open' ORDER BY id", pair);
  const over = (r) => r.kind === 'agreement' && !!r.due && Date.parse(r.due) + 2 * DAY < now(); // it was about one day, and that day is over everywhere on earth
  const inForce = (pair) => live(pair).filter((r) => r.kind === 'agreement' && !over(r));
  function day(v) {
    const s = optional(v, 10, 'The date'); if (!s) return null;
    need(/^\d{4}-\d\d-\d\d$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString?.().startsWith(s), 'Write a date as year-month-day, for example 2027-05-04.'); return s;
  }
  // "Trip for Dad" and "A trip for Dad" are one heading: the one that is there already.
  const bare = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^(?:an?|the|our|my|your)\s+/, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const known = (pair, part) => { if (part) for (const r of db.all("SELECT part FROM sheet WHERE pair_id=? AND part IS NOT NULL AND state='open' ORDER BY id LIMIT 300", pair)) { const old = db.open(r.part); if (bare(old) === bare(part)) return old; } return part; };
  const headingOn = (pair) => (v) => { const s = optional(v, 60, 'The heading'); return s ? known(pair, s.replace(/\s+/g, ' ')) : null; };

  // Whose turn it is with something that is still to settle: whoever has not said anything yet, otherwise the side that did not speak last.
  const turnOf = (r, people) => { const v = r.views ? JSON.parse(db.open(r.views)) : {}, silent = people.filter((x) => !v[x]); return silent.length ? silent : people.filter((x) => x !== r.changed_by); };
  /** One entry as this side sees it: "me" is the person who looks, "them" the other one. */
  function show(r, me) {
    const side = (id) => (!id ? null : id === 'both' ? 'both' : id === me ? 'me' : 'them'), asked = r.kind === 'todo' && r.state === 'open' && !!r.asked_by, p = r.kind === 'settle' ? db.get('SELECT a,b FROM pairs WHERE id=?', r.pair_id) : null, views = r.views ? JSON.parse(db.open(r.views)) : {}, them = p && (p.a === me ? p.b : p.a), turn = p && r.state === 'open' ? turnOf(r, [p.a, p.b]) : [];
    return {
      ...(p ? { my_view: views[me], their_view: views[them], waits_for: turn.length === 2 ? 'both' : turn.length ? side(turn[0]) : undefined, settled_by: r.state === 'done' ? r.root ?? undefined : undefined } : {}),
      id: r.eid, kind: r.kind, text: db.open(r.body), heading: r.part ? db.open(r.part) : undefined, who: r.kind === 'todo' ? side(r.who) : undefined, due: r.due ?? undefined,
      state: r.state !== 'open' ? r.state : over(r) ? 'past' : r.doubt_by ? 'in_question' : asked ? 'asked' : 'open', ...(asked ? { waits_for: r.asked_by === me ? 'them' : 'me' } : {}), questioned_by: r.state === 'open' && r.doubt_by ? side(r.doubt_by) : undefined,
      taken_by: r.taken_by ?? undefined, by: r.made_by ? side(r.made_by) : 'both', agent: r.made_agent ?? undefined, at: r.created_at, changed_at: r.changed_at, changed_by: r.changed_by ? side(r.changed_by) : 'both', changed_agent: r.changed_agent ?? undefined,
      reminds_at: ['todo', 'settle'].includes(r.kind) && r.state === 'open' ? remind.at(me, r.eid) ?? undefined : undefined, version: r.ver, topic_id: r.topic_id && db.get('SELECT 1 AS x FROM topics WHERE id=?', r.topic_id) ? r.topic_id : undefined, rev: r.rev,
    };
  }
  const due1 = (x, y) => (x.due ?? '9').localeCompare(y.due ?? '9') || x.at - y.at;
  /** The whole sheet of one connection. With `past` also what is done, over or replaced, newest first. */
  function view(p, me, past = false) {
    const rows = live(p.id), all = rows.map((r) => show(r, me)), old = past ? [...rows.filter(over), ...db.all("SELECT * FROM sheet WHERE pair_id=? AND state<>'open' ORDER BY changed_at DESC, id DESC LIMIT 200", p.id)].map((r) => ({ ...show(r, me), root: r.root })) : [];
    const earlier = (r) => old.filter((o) => o.root && o.root === raw(p.id, r.id)?.root && o.state === 'replaced').map((o) => ({ version: o.version, text: o.text, from: o.at, until: o.changed_at }));
    return {
      connection_id: p.id, name: calls(p, me), open: p.state === 'open', version: p.sheet_rev, topic_id: p.sheet_topic ?? undefined,
      agreements: all.filter((e) => e.kind === 'agreement' && e.state !== 'past').map((e) => (past && e.version > 1 ? { ...e, earlier: earlier(e) } : e)), settle: all.filter((e) => e.kind === 'settle').sort(due1), todo: all.filter((e) => e.kind === 'todo').sort(due1), notes: all.filter((e) => e.kind === 'note'),
      ...(past ? { past: old.filter((e) => e.state !== 'replaced' && !(e.kind === 'settle' && e.state === 'done')).map(({ root, ...e }) => e) } : {}),
    };
  }
  /** Numbers only, without opening a single text. */
  function brief(p, me) {
    const c = { agreed: 0, settle: 0, my_turn: 0, todo: 0, mine: 0, asked_of_me: 0, notes: 0, in_question: 0 };
    for (const r of live(p.id)) {
      if (r.kind === 'note') c.notes += 1; else if (r.kind === 'settle') { c.settle += 1; if (turnOf(r, [p.a, p.b]).includes(me)) c.my_turn += 1; } else if (r.kind === 'agreement') { if (!over(r)) { c.agreed += 1; if (r.doubt_by) c.in_question += 1; } } else { c.todo += 1; if (r.who === me || r.who === 'both') c.mine += 1; if (r.asked_by && r.asked_by !== me) c.asked_of_me += 1; }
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
    if (t) { if (t.state !== 'talking' || t.expires_at < FAR) db.run("UPDATE topics SET state='talking', ended_at=NULL, expires_at=? WHERE id=?", FAR, t.id); return topicOf(t.id, me); }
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
    const me = actor.me, list = input.changes; need(Array.isArray(list) && list.length, 'Say what should change.'); need(list.length <= 30, 'At most 30 changes at once.');
    return act(() => {
      const p = opened(input.connection_id, me), other = otherOf(p, me), t = input.topic_id ? topicOf(input.topic_id, me) : ownTopic(p, me), key = optional(input.key, 200, 'The key') ?? undefined;
      need(t.pair_id === p.id, 'This conversation is with somebody else.', 409); canWrite(t);
      const said = again(t, me, key); if (said) return result(p, me, t, { m: said, held: said.state === 'held', again: true, hits: [] }, JSON.parse(db.open(said.more)).sheet ?? []);
      const I = nameOf(me), they = nameOf(other), by = (d) => (d ? `, by ${d}` : ''), whom = (w) => ({ me: I, them: they, both: 'both' }[w] ?? 'nobody yet'), side = (id) => (!id ? null : id === 'both' ? 'both' : id === me ? 'me' : 'them');
      const ops = [], lines = [], parts = [], heading = headingOn(p.id), later = []; let loud = false, there = 0;
      const own = `Only ${calls(p, me)}’s side can take that on. Nobody can promise for somebody else: put it on the sheet with responsible "contact", and it is asked of them.`;
      const say = (line, part) => { lines.push(line); parts.push(part); };
      for (const c of list) {
        need(c && typeof c === 'object', 'Every change is an object.'); need(c.who === undefined || c.who === null || ['me', 'them', 'both'].includes(c.who), 'Unknown person.');
        if (!c.id) {
          need(['todo', 'note', 'settle'].includes(c.kind), 'Say what a new entry is: to_settle, to_do or good_to_know. Agreements come from a proposal that both people have said yes to.');
          if (c.kind === 'settle') {
            const body = text(c.text, 1000, 'The question to be settled'), part = heading(c.heading), due = day(c.due), view = optional(c.view, 1000, 'What your side would like'); need(!c.who && !c.state, 'Nobody does this alone: it is settled when both people say yes to a proposal that names it.');
            if (live(p.id).some((r) => r.kind === 'settle' && db.open(r.body).toLowerCase() === body.toLowerCase())) { there += 1; continue; }
            loud = true; ops.push({ id: newId('n'), add: true, kind: 'settle', text: body, part, who: null, due, state: 'open', ...(view ? { view } : {}) }); say(`Still to settle: ${body}${by(due)}${view ? `\n${I}: ${view}` : ''}`, part); continue;
          }
          need(!c.view, 'Only something that is still to settle has views.');
          const body = text(c.text, 1000, 'The text of the entry'), part = heading(c.heading), todo = c.kind === 'todo', who = todo ? c.who ?? null : null, due = todo ? day(c.due) : null, state = c.state ?? 'open';
          need(todo || (!c.who && !c.due && !c.state), 'Only a to-do has somebody who does it, a date and a status.'); need(['open', 'accepted', 'done'].includes(state), 'A new to-do is open, or done already.'); need(state !== 'accepted' || who === 'me', own, 403, 'not_yours');
          if (live(p.id).some((r) => r.kind === c.kind && db.open(r.body).toLowerCase() === body.toLowerCase() && side(r.who) === who && (r.due ?? null) === due)) { there += 1; continue; } // both agents had the same idea
          // What an agent puts on its own person's side without their word is asked of them as well. Then the agent has to go and ask.
          const yes = state === 'accepted' || !actor.agent, mine = todo && state !== 'done' && who === 'me' && !yes, ask = todo && state !== 'done' && (who === 'them' || who === 'both'); loud ||= ask;
          ops.push({ id: newId('n'), add: true, kind: c.kind, text: body, part, who, due, state: state === 'done' ? 'done' : 'open', ask, ...(mine ? { mine } : {}), ...(c.remind ? { remind: c.remind } : {}) });
          say(!todo ? `Good to know: ${body}` : state === 'done' ? `Done: ${body}${who ? ` (${whom(who)})` : ''}` : who === 'me' ? (mine ? `For ${I}, who has not said yes yet: ${body}${by(due)}` : `${I} takes on: ${body}${by(due)}`) : who === 'them' ? `Asked of ${they}: ${body}${by(due)}` : who === 'both' ? `For both, asked of ${they} too: ${body}${by(due)}` : `Open, nobody has it yet: ${body}${by(due)}`, part); continue;
        }
        const r = raw(p.id, c.id); need(r, 'There is no such entry on this sheet. Call read_sheet for the ids.', 404, 'not_found');
        need(r.kind !== 'agreement', 'Both people have agreed on this, so only both can change it. Propose the new version with create_proposal and replaces_agreement; it counts when both have said yes.', 409, 'agreement');
        need(!['replaced', 'ended'].includes(r.state) && (r.kind !== 'settle' || r.state !== 'done'), r.kind === 'settle' ? 'This is settled already: see the agreements.' : 'This entry is not on the sheet anymore.', 409, 'changed');
        need(input.version === undefined || r.rev <= input.version || r.changed_by === me, `${calls(p, me)}’s side has changed this entry since you read it. Look at it again, then decide.`, 409, 'changed', { entry_id: r.eid, text: db.open(r.body), version: p.sheet_rev });
        const before = { text: db.open(r.body), part: r.part ? db.open(r.part) : null, who: side(r.who), due: r.due ?? null }, set = {}, todo = r.kind === 'todo', theirs = r.made_by !== me; // asked for by the other side, or agreed by both
        if (c.text !== undefined) { const v = text(c.text, 1000, 'The text of the entry'); if (v !== before.text) set.text = v; }
        if (c.heading !== undefined) { const v = heading(c.heading); if (v !== before.part) set.part = v; }
        if (todo && c.who !== undefined && (c.who ?? null) !== before.who) set.who = c.who ?? null;
        if (todo && c.due !== undefined) { const v = day(c.due); if (v !== before.due) set.due = v; }
        const now1 = { ...before, ...set }, terms = 'text' in set || 'who' in set || 'due' in set;
        if (r.kind === 'settle') {
          need(!c.who, 'Nobody does this alone.'); need([undefined, 'dropped', 'open'].includes(c.state), 'This is settled when both people have said yes: create_proposal with settles. Use dropped if it does not matter anymore.');
          const view = c.view === undefined ? undefined : text(c.view, 1000, 'What your side would like'); if (c.due !== undefined) { const v = day(c.due); if (v !== before.due) set.due = v; } const was = (r.views ? JSON.parse(db.open(r.views)) : {})[me]; if (view !== undefined && view !== was) set.view = view; if (c.state && c.state !== r.state) set.state = c.state;
          if (c.remind) later.push([r.eid, c.remind]); if (!Object.keys(set).length) { if (!c.remind) there += 1; continue; } loud ||= !!set.view || set.state === 'open';
          const q = set.text ?? before.text; ops.push({ id: r.eid, set }); say(set.state === 'dropped' ? `Does not have to be settled anymore: ${q}` : set.view ? `Still to settle: ${q}\n${I}: ${set.view}` : `Still to settle, changed: ${q}${by('due' in set ? set.due : before.due)}`, 'part' in set ? set.part : before.part); continue;
        }
        need(c.view === undefined, 'Only something that is still to settle has views.');
        if (!todo) { need(!c.who && !c.due, 'Only a to-do has somebody who does it, and a date.'); need([undefined, 'dropped', 'open'].includes(c.state), 'Something that is good to know is just there. Use dropped to take it off.'); } else need([undefined, 'accepted', 'declined', 'done', 'dropped', 'open'].includes(c.state), 'The status is accepted, declined, done, open or dropped.');
        let line = null;
        if (c.state === 'accepted') {
          need(now1.who !== 'them', own, 403, 'not_yours'); if (!now1.who) set.who = now1.who = 'me';
          if (r.state !== 'open' || r.asked_by === other || 'who' in set || terms) { set.taken = true; if (r.state !== 'open') set.state = 'open'; line = `${I} takes on: ${now1.text}${by(now1.due)}`; }
        } else if (c.state === 'declined') { need(now1.who !== 'them', `That is for ${calls(p, me)} to say. If your person does not need it anymore, use dropped.`, 403, 'not_yours'); if (r.state === 'open') { set.state = 'dropped'; loud = true; line = `Not taken on by ${I}: ${now1.text}`; } } else if (c.state === 'done') { if (r.state !== 'done') { set.state = 'done'; loud ||= theirs && now1.who !== 'them'; line = `Done: ${now1.text}`; } } else if (c.state === 'dropped') { if (r.state !== 'dropped') { set.state = 'dropped'; loud ||= todo && (theirs || ['them', 'both'].includes(now1.who)); line = `${todo ? 'No longer needed' : 'Taken off'}: ${now1.text}`; } } else if (c.state === 'open' && r.state !== 'open') { set.state = 'open'; loud ||= ['them', 'both'].includes(now1.who); line = `Open again: ${now1.text}${todo ? ` (${whom(now1.who)}${by(now1.due)})` : ''}`; }
        if (todo && terms && (set.state ?? r.state) === 'open' && !set.taken) { // whoever changes what the other one is to do asks anew
          if (['them', 'both'].includes(now1.who)) { set.ask = true; loud = true; } else if (now1.who === 'me' && 'who' in set) set.taken = true; else if (!now1.who) set.free = true; else if (theirs && 'due' in set) loud = true;
        }
        if (c.remind) later.push([r.eid, c.remind]); // private: no word of it leaves
        if (!Object.keys(set).length) { if (!c.remind) there += 1; continue; }
        if (!line) line = `Changed: ${now1.text}${todo ? ` (${whom(now1.who)}${by(now1.due)})` : ''}`; if ('text' in set) line += `. Before: ${before.text}`; else if (!line.startsWith('Changed')) line += ''; else if ('due' in set || 'who' in set) line += `. Before: ${whom(before.who)}${by(before.due)}`;
        ops.push({ id: r.eid, set }); say(line, now1.part);
      }
      const note = optional(input.note, 2000, 'The note'), put = () => { for (const [eid, at] of later) remind.set(me, eid, at); };
      if (!ops.length) { put(); return { ...result(p, me, t, null, later.map(([id]) => ({ id }))), again: !later.length, noted: later.length > 0, there }; }
      need(live(p.id).length + ops.filter((o) => o.add).length <= MAX, `There are ${MAX} entries on this sheet. Take off what is over.`, 409, 'full');
      const one = parts.every((x) => x === parts[0]) ? parts[0] : null, head = `Collaboration Sheet${one ? `, ${one}` : ''}:`, quiet = typeof input.notify === 'boolean' ? !input.notify : !(loud || note);
      const body = [note, `${head}\n${lines.map((l, i) => `${!one && parts[i] ? `[${parts[i]}] ` : ''}${l}`).join('\n')}`].filter(Boolean).join('\n\n');
      const r = write(t, actor, { kind: 'message', type: 'fyi', body, more: { sheet: ops, ...(quiet ? { quiet: true } : {}), ...(note ? { said: true } : {}) }, key }); if (!r.again) trace(me, actor, 'sheet', { contact: calls(p, me) }); if (!r.held) put();
      return result(pairOf(p.id, me), me, t, r, ops, quiet);
    });
  }
  const result = (p, me, t, r, ops, quiet = false) => ({ held: !!r?.held, why: r?.why, hits: r?.hits ?? [], again: r?.again || undefined, message_id: r?.m.mid, topic_id: t.id, quiet, entries: ops.map((o) => raw(p.id, o.id)).filter(Boolean).map((x) => show(x, me)), version: db.get('SELECT sheet_rev AS n FROM pairs WHERE id=?', p.id).n });
  const turn = (pair) => db.get('UPDATE pairs SET sheet_rev=sheet_rev+1 WHERE id=? RETURNING sheet_rev AS n', pair).n;

  /** The message with the change has left: now it counts. Called for every such message, in the same transaction. */
  function apply(t, m, ops) {
    const me = m.person_id, id = (w) => (w === 'me' ? me : w === 'them' ? t.other : w === 'both' ? 'both' : null), how = m.agent_name ? 'agent' : 'person', at = now(), rev = turn(t.pair_id);
    for (const o of ops) {
      if (o.add) {
        db.run('INSERT OR IGNORE INTO sheet(eid,pair_id,kind,part,body,who,due,state,asked_by,taken_at,taken_by,topic_id,made_by,made_agent,changed_by,changed_agent,created_at,changed_at,rev,views) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          o.id, t.pair_id, o.kind, o.part ? db.seal(o.part) : null, db.seal(o.text), id(o.who), o.due, o.state, o.ask ? me : o.mine ? t.other : null, o.who === 'me' && !o.mine ? at : null, o.who === 'me' && !o.mine ? how : null, t.id, me, m.agent_name, me, m.agent_name, at, at, rev, o.view ? db.seal(JSON.stringify({ [me]: o.view })) : null); if (o.kind === 'settle') remind.plan(o.id, [me, t.other]); if (o.kind === 'todo') { remind.plan(o.id, [me, t.other]); if (o.remind && ['me', 'both'].includes(o.who)) remind.set(me, o.id, o.remind); } continue;
      }
      const r = raw(t.pair_id, o.id), s = o.set; if (!r || ['replaced', 'ended'].includes(r.state)) continue;
      if (r.kind === 'agreement') { // only the people themselves, see stand()
        if (m.agent_name) continue;
        if (s.stand === true) db.run('UPDATE sheet SET doubt_by=NULL, doubt_at=NULL, changed_at=?, rev=? WHERE id=?', at, rev, r.id); else if (r.doubt_by && r.doubt_by !== me) db.run("UPDATE sheet SET state='ended', changed_by=NULL, changed_agent=NULL, changed_at=?, rev=? WHERE id=?", at, rev, r.id); else db.run('UPDATE sheet SET doubt_by=?, doubt_at=?, changed_at=?, rev=? WHERE id=?', me, at, at, rev, r.id);
        continue;
      }
      if (r.kind === 'settle') {
        if (r.state === 'done') continue; const views = { ...(r.views ? JSON.parse(db.open(r.views)) : {}), ...(s.view ? { [me]: s.view } : {}) };
        db.run('UPDATE sheet SET body=?, part=?, due=?, state=?, views=?, changed_by=?, changed_agent=?, changed_at=?, rev=? WHERE id=?', 'text' in s ? db.seal(s.text) : r.body, 'part' in s ? (s.part ? db.seal(s.part) : null) : r.part, 'due' in s ? s.due : r.due, s.state ?? r.state, Object.keys(views).length ? db.seal(JSON.stringify(views)) : null, me, m.agent_name, at, rev, r.id); remind.plan(r.eid, [me, t.other]); continue;
      }
      const who = 'who' in s ? id(s.who) : r.who;
      db.run('UPDATE sheet SET body=?, part=?, who=?, due=?, state=?, asked_by=?, taken_at=?, taken_by=?, changed_by=?, changed_agent=?, changed_at=?, rev=? WHERE id=?', 'text' in s ? db.seal(s.text) : r.body, 'part' in s ? (s.part ? db.seal(s.part) : null) : r.part, who, 'due' in s ? s.due : r.due, s.state ?? r.state,
        s.ask ? me : s.taken || s.free ? null : r.asked_by, s.taken ? at : s.ask || s.free ? null : r.taken_at, s.taken ? how : s.ask || s.free ? null : r.taken_by, me, m.agent_name, at, rev, r.id);
      if (r.kind === 'todo') remind.plan(r.eid, [me, t.other]);
    }
  }

  // ---- Agreements ------------------------------------------------------------------------------------------------
  /** What comes with a proposal: who does what if both say yes, until when it counts, and which agreement it would take the place of. All of it is in the text that both people see. */
  function terms(t, me, input) {
    const until = day(input.until), todo = (input.todo ?? []).map((x) => ({ text: text(x.text, 1000, 'The text of the to-do'), who: x.who ?? null, due: day(x.due) })), old = input.replaces ? raw(t.pair_id, input.replaces) : null, open = input.settles ? raw(t.pair_id, input.settles) : null;
    need(!input.settles || (open?.kind === 'settle' && open.state === 'open'), 'There is nothing with this id that is still to settle. Call read_sheet for the ids.', 404, 'not_found');
    need(todo.length <= 20, 'At most 20 to-dos in one proposal.'); need(todo.every((x) => ['me', 'them', 'both'].includes(x.who)), 'Say who does it: your_side, contact or both.');
    need(!input.replaces || (old?.kind === 'agreement' && old.state === 'open'), 'There is no such agreement on the sheet. Call read_sheet for the ids.', 404, 'not_found');
    if (!until && !todo.length && !old && !open) return null;
    const I = nameOf(me), they = t.other === '?' ? t.otherName : nameOf(t.other), lines = [open ? `This settles: “${db.open(open.body)}”` : null, todo.length ? `Who does what:\n${todo.map((x) => `- ${{ me: I, them: they, both: 'Both' }[x.who]}: ${x.text}${x.due ? `, by ${x.due}` : ''}`).join('\n')}` : null, until ? `This counts until ${until}.` : null, old ? `It takes the place of what you agreed on before: “${db.open(old.body)}”` : null];
    return { deal: { text: null, todo, until, replaces: old?.eid ?? null, settles: open?.eid ?? null }, add: lines.filter(Boolean).join('\n\n') };
  }
  /** Both people have said yes. Now it is an agreement, and what each of them does in it is promised by both. */
  function agree(t, row) {
    const more = row.more ? JSON.parse(db.open(row.more)) : {}, deal = more.deal ?? {}, at = now(), rev = turn(t.pair_id), id = (w) => (w === 'me' ? row.person_id : w === 'them' ? otherOf(t.pair, row.person_id) : 'both'), words = deal.text ?? db.open(row.body), title = db.open(t.title), part = words.toLowerCase().startsWith(title.toLowerCase().replace(/…$/, '')) ? null : known(t.pair_id, title.slice(0, 60));
    const same = inForce(t.pair_id).find((r) => r.topic_id === t.id && db.open(r.body) === words), old = deal.replaces ? raw(t.pair_id, deal.replaces) : same; if (same && !deal.replaces) return same.eid;
    const asked = deal.settles ? raw(t.pair_id, deal.settles) : null, under = asked ? asked.part : part ? db.seal(part) : null;
    const eid = newId('n'), from = old && ['open', 'ended'].includes(old.state) ? old : null;
    db.run("INSERT INTO sheet(eid,pair_id,kind,part,body,due,state,topic_id,root,ver,created_at,changed_at,rev) VALUES(?,?,'agreement',?,?,?,'open',?,?,?,?,?,?)", eid, t.pair_id, from?.part ?? under, db.seal(words), deal.until ?? null, t.id, from?.root ?? eid, (from?.ver ?? 0) + 1, at, at, rev);
    if (from) db.run("UPDATE sheet SET state='replaced', doubt_by=NULL, changed_by=NULL, changed_agent=NULL, changed_at=?, rev=? WHERE id=?", at, rev, from.id);
    const open = asked; if (open?.kind === 'settle' && open.state === 'open') { db.run("UPDATE sheet SET state='done', root=?, changed_by=NULL, changed_agent=NULL, changed_at=?, rev=? WHERE id=?", eid, at, rev, open.id); remind.plan(open.eid, [row.person_id, otherOf(t.pair, row.person_id)]); }
    for (const x of deal.todo ?? []) { const todo = newId('n'); db.run("INSERT INTO sheet(eid,pair_id,kind,part,body,who,due,state,taken_at,taken_by,topic_id,created_at,changed_at,rev) VALUES(?,?,'todo',?,?,?,?,'open',?,'both',?,?,?,?)", todo, t.pair_id, from?.part ?? under, db.seal(x.text), id(x.who), x.due, at, t.id, at, at, rev); remind.plan(todo, [row.person_id, otherOf(t.pair, row.person_id)]); }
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
  const sweep = () => { db.run("DELETE FROM sheet WHERE (state<>'open' AND changed_at<?) OR (kind='agreement' AND due IS NOT NULL AND due<?)", now() - KEPT, new Date(now() - KEPT).toISOString().slice(0, 10)); };
  const isSheet = (t) => t.pair.sheet_topic === t.id;

  return { view, brief, asks, agenda, turnOf, touching, change, apply, terms, agree, stand, forget, sweep, isSheet, inForce: (p, me) => inForce(p.id).map((r) => show(r, me)) };
}
