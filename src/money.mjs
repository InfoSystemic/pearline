// Money between two people, in plain numbers. Every amount is said for the other usual periods, too: 10 a day and 70 a week are the same, and both sides should
// see that. An amount both have agreed on can keep count: whoever spends something tells their own agent, it is written down here, and both sides know the number
// at any time. Nobody has to bring it up, and nobody is blamed. Pearline moves no money and sees no account. It adds up what it is told.

const DAY = 86_400_000, YEAR = 365.25, LONG = { day: 1, week: 7, month: YEAR / 12, year: YEAR }, MARKS = [0.8, 1], SILENT = [7, 14, 28];
// What an amount comes to on an average day. “10 a day on 22 paid days a month” is 220 a month, and not 304.
const daily = (m) => (m.every === 'day' && m.days ? (m.amount * m.days * 12) / YEAR : m.amount / LONG[m.every]);
const WHOLE = new Set(['IDR', 'VND', 'JPY', 'KRW', 'CLP', 'COP', 'HUF', 'ISK', 'LAK', 'MMK', 'KHR', 'PYG', 'UGX']); // nobody counts the hundredths of these
const iso = (t) => new Date(t).toISOString().slice(0, 10), plus = (day, n) => iso(Date.parse(day) + n * DAY), cents = (v) => Math.round(v * 100) / 100;
export const named = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
export const sum1 = (v, cur) => `${(WHOLE.has(cur) || Math.abs(v - Math.round(v)) < 0.005 ? String(Math.round(v)) : v.toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ${cur}`;

// What Pearline itself adds to a proposal, in the language of the proposal: both people say yes to these words.
const EN = { money: 'Money:', per: { day: 'a day', week: 'a week', month: 'a month', year: 'a year', once: 'once' }, about: (x) => ` (that is about ${x})`, by: (who) => `paid by ${who}`, both: 'both', covers: 'Covers', not: 'Does not cover', days: (n) => ` on ${n} days a month`, all: 'Together, about', count: (x) => `The sheet keeps count of: ${x}.`, out: 'Not included', except: 'Exceptions', what: 'Who does what:', Both: 'Both', due: (d) => `, by ${d}`, until: (d) => `This counts until ${d}.`, review: (d) => `Both look at it again on ${d}.`, settles: 'This settles', before: 'It takes the place of what you agreed on before', instead: 'instead of' };
const TH = { money: 'เรื่องเงิน:', per: { day: 'ต่อวัน', week: 'ต่อสัปดาห์', month: 'ต่อเดือน', year: 'ต่อปี', once: 'ครั้งเดียว' }, about: (x) => ` (ประมาณ ${x})`, by: (who) => `ผู้จ่าย: ${who}`, both: 'ทั้งสองคน', covers: 'รวมถึง', not: 'ไม่ครอบคลุม', days: (n) => ` เดือนละ ${n} วัน`, all: 'รวมทั้งหมดประมาณ', count: (x) => `แผ่นงานจะนับยอดของ: ${x}`, out: 'ไม่รวม', except: 'ข้อยกเว้น', what: 'ใครทำอะไร:', Both: 'ทั้งสองคน', due: (d) => ` ภายใน ${d}`, until: (d) => `มีผลถึงวันที่ ${d}`, review: (d) => `ทั้งสองคนจะกลับมาดูเรื่องนี้อีกครั้งวันที่ ${d}`, settles: 'ข้อนี้ตอบคำถาม', before: 'ใช้แทนข้อตกลงเดิม', instead: 'แทน' };
export const tongue = (text) => (/[\u0e00-\u0e7f]/.test(text) ? TH : EN);

/** The period a day lies in: its first and its last day. An amount that is there once counts from the beginning to the end. */
export function period(every, day) {
  const [y, m] = day.split('-').map(Number);
  if (every === 'day') return [day, day];
  if (every === 'week') { const from = plus(day, -((new Date(day).getUTCDay() + 6) % 7)); return [from, plus(from, 6)]; }
  if (every === 'month') return [`${day.slice(0, 7)}-01`, iso(Date.UTC(y, m, 0))];
  if (every === 'year') return [`${y}-01-01`, `${y}-12-31`];
  return ['0000-01-01', '9999-12-31'];
}
const label = (every, from) => ({ month: () => new Date(`${from}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }), week: () => `the week from ${from}`, year: () => from.slice(0, 4), day: () => from }[every]?.() ?? 'all of it');
const NOW = { day: 'today', week: 'this week', month: 'this month', year: 'this year', once: 'so far' };

export function makeMoney({ db, now, need, optional, oneLine, dayOf }) {
  const days1 = (n, every) => { if (n === undefined || n === null) return undefined; need(every === 'day', 'Paid days a month only go with an amount a day.'); need(Number.isInteger(n) && n >= 1 && n <= 31, 'Paid days a month: 1 to 31.'); return n; };
  /** What an agent or a person has written about money, checked. */
  function read(list) {
    need(Array.isArray(list) && list.length <= 20, 'At most 20 amounts.');
    const rows = list.map((x) => {
      const what = oneLine(x.for, 120, 'What the amount is for'), currency = String(x.currency ?? '').toUpperCase(), every = x.every ?? 'once', amount = cents(Number(x.amount));
      need(Number.isFinite(amount) && amount > 0 && amount < 1e12, 'The amount is a number above zero.'); need(/^[A-Z]{3}$/.test(currency), 'Write the currency with three letters: USD, EUR, THB, IDR.'); need(every === 'once' || LONG[every], 'Say how often: once, day, week, month or year.');
      need(['me', 'them', 'both'].includes(x.by), 'Say who pays: your_side, contact or both.'); return { for: what, amount, currency, every, by: x.by, covers: optional(x.covers, 200, 'What it covers') ?? undefined, not: optional(x.not, 200, 'What it does not cover') ?? undefined, days: days1(x.days, every), count: x.count === true || undefined };
    });
    need(new Set(rows.map((r) => named(r.for))).size === rows.length, 'Two amounts have the same name. Give each of them its own.'); return rows;
  }
  /** The same in words, for both people: each amount also for the other periods, and what it adds up to. */
  function words(rows, I, they, text) {
    if (!rows.length) return null; const L = tongue(text), total = new Map(), per = (m, u) => `${sum1(daily(m) * LONG[u], m.currency)} ${L.per[u]}`;
    const lines = rows.map((m) => { if (m.every !== 'once') { const s = total.get(m.currency) ?? { n: 0, v: 0 }; s.n += 1; s.v += daily(m); total.set(m.currency, s); } return `- ${m.for}: ${sum1(m.amount, m.currency)} ${L.per[m.every]}${m.days ? L.days(m.days) : ''}${m.every === 'once' ? '' : L.about(['day', 'week', 'month'].filter((u) => u !== m.every).map((u) => per(m, u)).join(', '))}, ${L.by({ me: I, them: they, both: L.both }[m.by])}${m.covers ? `. ${L.covers}: ${m.covers}` : ''}${m.not ? `. ${L.not}: ${m.not}` : ''}`; });
    const all = [...total].filter(([, s]) => s.n > 1).map(([cur, s]) => `${L.all}: ${sum1(s.v * 7, cur)} ${L.per.week}, ${sum1(s.v * LONG.month, cur)} ${L.per.month}`), counted = rows.filter((m) => m.count).map((m) => m.for);
    return [L.money, ...lines, ...all, ...(counted.length ? [L.count(counted.join(', '))] : [])].join('\n');
  }
  const open = (s) => { const x = JSON.parse(db.open(s.body)); return { id: s.sid, key: x.k, amount: x.a, what: x.w, ref: x.r, why: x.why, refund_of: x.of, state: s.state, day: s.day, by: s.made_by, agent: s.made_agent ?? undefined, at: s.created_at, arrived: s.ok_at ?? undefined }; };
  const entries = (root, m, from, until) => db.all("SELECT * FROM spent WHERE root=? AND day>=? AND day<=? AND state<>'void' ORDER BY day, id", root, from, until).map(open).filter((x) => x.key === named(m.for)), total = (list) => cents(list.filter((x) => x.state !== 'planned').reduce((n, x) => n + x.amount, 0)), ahead = (list) => cents(list.filter((x) => x.state === 'planned').reduce((n, x) => n + x.amount, 0));
  /**
   * Where a counted amount stands today, as this person sees it: what was spent, what is only planned, and what it would come to at this pace. What somebody
   * wants to spend is never counted as spent.
   */
  function state(r, m, who) {
    const today = dayOf(who), [from, until] = period(m.every, today), list = entries(r.root ?? r.eid, m, from, until), used = total(list), planned = ahead(list), all = (Date.parse(until) - Date.parse(from)) / DAY + 1, gone = (Date.parse(today) - Date.parse(from)) / DAY + 1, paid = list.filter((x) => x.state !== 'planned');
    return { used, left: cents(m.amount - used), ...(planned ? { planned, left_after: cents(m.amount - used - planned) } : {}), ...(list.some((x) => x.state === 'disputed') ? { disputed: cents(list.filter((x) => x.state === 'disputed').reduce((n, x) => n + x.amount, 0)) } : {}), ...(m.every === 'once' ? {} : { from, until, days_left: Math.round((Date.parse(until) - Date.parse(today)) / DAY) }), ...(['week', 'month', 'year'].includes(m.every) && gone / all >= 0.25 && gone < all && paid.length >= 3 ? { pace: cents((used / gone) * all) } : {}), entries: list.slice(-30).reverse().map(({ key, ...x }) => x) };
  }
  const bare = (v, cur) => sum1(v, cur).replace(` ${cur}`, '');
  /** Something was spent, or somebody plans to: what is to be written down, the sentence both sides read, and whether it is time to say something. */
  function spend(r, rows, x, who, other, before1 = []) { // before1: what the same call has written down already
    const counted = rows.filter((m) => m.count); need(counted.length, 'Nothing is counted for this agreement. To count something, propose a new version with money and keep_count.', 409, 'not_counted');
    const back = x.refund_of ? db.get('SELECT * FROM spent WHERE sid=? AND root=?', String(x.refund_of), r.root ?? r.eid) : null; need(!x.refund_of || back, 'There is no such amount.', 404, 'not_found'); const was = back ? open(back) : null;
    const m = was ? counted.find((y) => named(y.for) === was.key) : x.for ? counted.find((y) => named(y.for) === named(x.for)) : counted.length === 1 ? counted[0] : null; need(m, `Say which amount it belongs to: ${counted.map((y) => `“${y.for}”`).join(', ')}.`);
    const v0 = cents(Number(x.amount ?? (was ? was.amount : NaN))), v = was ? -Math.abs(v0) : v0, today = dayOf(who), plan = x.planned === true, day = x.on ?? today, what = optional(x.what, 200, 'What it was') ?? (was ? `Refund: ${was.what ?? m.for}` : undefined), ref = optional(x.reference, 120, 'The reference') ?? undefined; need(Number.isFinite(v) && v !== 0 && Math.abs(v) < 1e12, 'The amount is a number, and not zero. For money that came back, or a correction: a negative one.'); need(!was || Math.abs(v) <= was.amount, 'No more can come back than was spent.'); need(!plan || v > 0, 'Something planned is an amount above zero.');
    need(!x.currency || String(x.currency).toUpperCase() === m.currency, `“${m.for}” is counted in ${m.currency}. Convert it first, and say so in what: the original amount, the rate, its day and where it is from.`); need(/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)), 'Write the day as year-month-day, for example 2027-05-04.'); need(plan || day <= plus(today, 1), 'That day has not come yet. If it is only planned, say so with planned: true.'); need(day > plus(today, -400) && day < plus(today, 400), 'That is more than a year away.');
    const root = r.root ?? r.eid, [from, until] = period(m.every, day), list = [...entries(root, m, from, until), ...before1.filter((y) => y.root === root && y.k === named(m.for) && y.d >= from && y.d <= until).map((y) => ({ amount: y.a, by: who, day: y.d, state: y.s }))], twin = x.another === true || was ? null : list.find((y) => y.by !== who && y.amount === v && Math.abs(Date.parse(y.day) - Date.parse(day)) <= DAY);
    need(!twin, `${other}’s side has already written down ${sum1(v, m.currency)}${twin?.what ? ` (${twin.what})` : ''} for ${twin?.day}. If this is something else, send it again with another: true.`, 409, 'twice');
    const before = total(list), plans = ahead(list), after = plan ? before : cents(before + v), sum = cents(after + plans + (plan ? v : 0)), current = m.every === 'once' || (today >= from && today <= until), left = Math.round((Date.parse(until) - Date.parse(today)) / DAY), togo = m.every === 'once' || m.every === 'day' ? '' : left === 0 ? ', on the last day' : `, with ${left} ${left === 1 ? 'day' : 'days'} to go`, when = current ? NOW[m.every] : `for ${label(m.every, from)}`;
    // What is only planned is looked at before it is spent: then there is still a choice.
    const mark = plan ? (sum > m.amount ? 'plan' : undefined) : current ? MARKS.findLast((k) => before < k * m.amount && after >= k * m.amount) : undefined, over = plan ? sum > m.amount : current && after > m.amount, more = (n) => `${sum1(n - m.amount, m.currency)} more than agreed`;
    return { put: { k: named(m.for), a: v, w: what, d: day, r: ref, of: was?.id, s: plan ? 'planned' : 'paid' }, mark, over, line: plan ? `Planned for ${m.for}, not spent yet: ${sum1(v, m.currency)}${what ? `, ${what}` : ''}${day === today ? '' : ` (${day})`}. With that it would be ${bare(sum, m.currency)} of ${sum1(m.amount, m.currency)} ${when}${sum > m.amount ? `, ${more(sum)}` : ''}`
      : `${m.for}: ${sum1(v, m.currency)}${what ? `, ${what}` : ''}${ref ? `, reference ${ref}` : ''}${day === today ? '' : ` (${day})`}. That makes ${bare(after, m.currency)} of ${sum1(m.amount, m.currency)} ${when}${mark !== undefined ? `${after > m.amount ? `, ${more(after)}` : ''}${togo}` : ''}` };
  }
  /** What becomes of an amount that is there already. Whoever wrote it can take it back or say that it is paid now; the other one says whether it has arrived, or that they see it differently. */
  function settle(r, rows, x, who, I) {
    const row = db.get("SELECT * FROM spent WHERE sid=? AND root=? AND state<>'void'", String(x.entry), r.root ?? r.eid); need(row, 'There is no such amount.', 404, 'not_found'); const e = open(row), m = rows.find((y) => named(y.for) === e.key), mine = e.by === who, as = x.as ?? 'arrived', name = `${m?.for ?? e.key}, ${m ? sum1(e.amount, m.currency) : e.amount}${e.what ? `, ${e.what}` : ''} (${e.day})`;
    need(!mine || !['arrived', 'disputed'].includes(as), 'The other side says whether it has arrived, or whether they see it differently.', 403, 'not_yours'); need(mine || !['paid', 'taken_back'].includes(as), 'Only the side that wrote it down can change that.', 403, 'not_yours');
    if (as === 'arrived') return e.arrived ? null : { set: { arrived: e.id }, line: `Arrived, says ${I}: ${name}` };
    if (as === 'paid') { need(e.state === 'planned', 'This is written down as paid already.', 409, 'changed'); const v = x.amount === undefined ? e.amount : cents(Number(x.amount)); need(Number.isFinite(v) && v > 0, 'The amount is a number above zero.'); const s = state(r, m, who), after = cents(s.used + v); return { set: { became: { sid: e.id, a: v, r: optional(x.reference, 120, 'The reference') ?? undefined, d: dayOf(who) } }, line: `Paid now: ${m.for}, ${sum1(v, m.currency)}${e.what ? `, ${e.what}` : ''}${v === e.amount ? '' : ` (planned were ${sum1(e.amount, m.currency)})`}. That makes ${bare(after, m.currency)} of ${sum1(m.amount, m.currency)} ${NOW[m.every]}`, mark: MARKS.findLast((k) => s.used < k * m.amount && after >= k * m.amount), over: after > m.amount, key: e.key }; }
    if (as === 'taken_back') return { set: { void: e.id }, line: `Taken back by ${I}: ${name}` };
    if (as === 'disputed') { const why = optional(x.what, 300, 'The reason'); need(why, 'Say in what how your person sees it.'); return { set: { disputed: e.id, why }, line: `${I} sees this differently: ${name}. Why: ${why}`, loud: true }; }
    need(as === 'agreed', 'Say arrived, paid, taken_back, disputed or agreed.'); need(e.state === 'disputed', 'Nobody sees this differently.', 409, 'changed'); need(!mine, 'The one who saw it differently says when it is settled.', 403, 'not_yours'); return { set: { agreed: e.id }, line: `Settled, ${I} is fine with it: ${name}`, loud: true };
  }
  const put = (sid, root, pair, x, m) => db.run('INSERT OR IGNORE INTO spent(sid,pair_id,root,body,day,made_by,made_agent,created_at,state) VALUES(?,?,?,?,?,?,?,?,?)', sid, pair, root, db.seal(JSON.stringify({ k: x.k, a: x.a, w: x.w, r: x.r, of: x.of })), x.d, m.person_id, m.agent_name, now(), x.s ?? 'paid');
  /** What was said about an amount counts when the message leaves. */
  function apply(root, s, me) {
    const row = (sid) => db.get('SELECT * FROM spent WHERE sid=? AND root=?', sid, root), t = now();
    if (s.arrived) db.run('UPDATE spent SET ok_by=?, ok_at=? WHERE sid=? AND root=? AND ok_by IS NULL AND made_by<>?', me, t, s.arrived, root, me);
    if (s.void) db.run("UPDATE spent SET state='void', changed_at=? WHERE sid=? AND root=? AND made_by=?", t, s.void, root, me);
    if (s.agreed) db.run("UPDATE spent SET state='paid', changed_at=? WHERE sid=? AND root=? AND state='disputed' AND made_by<>?", t, s.agreed, root, me);
    const x = s.became ? row(s.became.sid) : s.disputed ? row(s.disputed) : null; if (!x) return; const b = JSON.parse(db.open(x.body));
    if (s.became && x.made_by === me && x.state === 'planned') db.run("UPDATE spent SET state='paid', body=?, day=?, changed_at=? WHERE id=?", db.seal(JSON.stringify({ ...b, a: s.became.a, r: s.became.r ?? b.r })), s.became.d, t, x.id);
    if (s.disputed && x.made_by !== me && x.state === 'paid') db.run("UPDATE spent SET state='disputed', body=?, changed_at=? WHERE id=?", db.seal(JSON.stringify({ ...b, why: s.why })), t, x.id);
  }
  /** What there is to say about the counted amounts today, and the days on which there will be something again. Said to each person by their own agent. */
  function watch(r, rows, who, other) {
    const today = dayOf(who), say = [], days = [], root = r.root ?? r.eid;
    for (const m of rows.filter((x) => x.count)) {
      const [from, until] = period(m.every, today), ago = (d) => Math.round((Date.parse(today) - Date.parse(d)) / DAY), name = `“${m.for}”`;
      if (['week', 'month', 'year'].includes(m.every)) {
        days.push(plus(until, 1)); const [f1, u1] = period(m.every, plus(from, -1)), done = entries(root, m, f1, u1), used = total(done), [f2, u2] = period(m.every, plus(f1, -1)), over = used > m.amount, again = over && total(entries(root, m, f2, u2)) > m.amount;
        if (done.length && ago(u1) <= 4) say.push(`${name} for ${label(m.every, f1)}, agreed with ${other}: ${sum1(used, m.currency).replace(` ${m.currency}`, '')} of ${sum1(m.amount, m.currency)}${over ? `, ${sum1(used - m.amount, m.currency)} over. Say it as a number, and blame nobody.${again ? ` It is the second ${m.every} in a row: the arrangement does not work as it is, so do not just bring it up again.` : ''} Ask what would work better, another limit or something that changes, and propose it (create_proposal with replaces_agreement)` : '. It fits: one line is enough'}`);
      }
      if (['month', 'year', 'once'].includes(m.every)) { // a count that nobody feeds is worth nothing
        const last = entries(root, m, '0000-01-01', today).at(-1)?.day ?? iso(r.created_at), n = ago(last), next = SILENT.find((d) => d > n); if (next) days.push(plus(last, next));
        if (SILENT.some((d) => n >= d && n - d <= 2)) say.push(`Nothing has been written down for ${name} for ${n} days, agreed with ${other}. Ask in one line whether there was something, and put it on the sheet (update_sheet with entry_id ${r.eid} and spent)`);
      }
    }
    return { say, days };
  }
  /** Amounts in one proposal that seem to pay for the same thing. It finds candidates by their words; the agent looks. */
  const twice = (rows, shared) => rows.flatMap((a, i) => rows.slice(i + 1).filter((b) => shared(`${a.for} ${a.covers ?? ''}`, `${b.for} ${b.covers ?? ''}`) > 0).map((b) => [a.for, b.for]));
  const sweep = () => db.run('DELETE FROM spent WHERE day<? OR root NOT IN (SELECT COALESCE(root,eid) FROM sheet)', iso(now() - 400 * DAY));
  return { named, read, words, state, spend, settle, put, apply, watch, twice, sweep };
}
