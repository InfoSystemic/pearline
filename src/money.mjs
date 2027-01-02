// Money between two people, in plain numbers. Every amount is said for the other usual periods, too: 10 a day and 70 a week are the same, and both sides should
// see that. An amount both have agreed on can keep count: whoever spends something tells their own agent, it is written down here, and both sides know the number
// at any time. Nobody has to bring it up, and nobody is blamed. Pearline moves no money and sees no account. It adds up what it is told.

const DAY = 86_400_000, YEAR = 365.25, LONG = { day: 1, week: 7, month: YEAR / 12, year: YEAR }, MARKS = [0.8, 1], SILENT = [7, 14, 28];
const WHOLE = new Set(['IDR', 'VND', 'JPY', 'KRW', 'CLP', 'COP', 'HUF', 'ISK', 'LAK', 'MMK', 'KHR', 'PYG', 'UGX']); // nobody counts the hundredths of these
const iso = (t) => new Date(t).toISOString().slice(0, 10), plus = (day, n) => iso(Date.parse(day) + n * DAY), cents = (v) => Math.round(v * 100) / 100;
export const named = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
export const sum1 = (v, cur) => `${(WHOLE.has(cur) || Math.abs(v - Math.round(v)) < 0.005 ? String(Math.round(v)) : v.toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ${cur}`;

// What Pearline itself adds to a proposal, in the language of the proposal: both people say yes to these words.
const EN = { money: 'Money:', per: { day: 'a day', week: 'a week', month: 'a month', year: 'a year', once: 'once' }, about: (x) => ` (that is about ${x})`, by: (who) => `paid by ${who}`, both: 'both', covers: 'Covers', all: 'Together, about', count: (x) => `The sheet keeps count of: ${x}.`, out: 'Not included', except: 'Exceptions', what: 'Who does what:', Both: 'Both', due: (d) => `, by ${d}`, until: (d) => `This counts until ${d}.`, review: (d) => `Both look at it again on ${d}.`, settles: 'This settles', before: 'It takes the place of what you agreed on before' };
const TH = { money: 'เรื่องเงิน:', per: { day: 'ต่อวัน', week: 'ต่อสัปดาห์', month: 'ต่อเดือน', year: 'ต่อปี', once: 'ครั้งเดียว' }, about: (x) => ` (ประมาณ ${x})`, by: (who) => `ผู้จ่าย: ${who}`, both: 'ทั้งสองคน', covers: 'รวมถึง', all: 'รวมทั้งหมดประมาณ', count: (x) => `แผ่นงานจะนับยอดของ: ${x}`, out: 'ไม่รวม', except: 'ข้อยกเว้น', what: 'ใครทำอะไร:', Both: 'ทั้งสองคน', due: (d) => ` ภายใน ${d}`, until: (d) => `มีผลถึงวันที่ ${d}`, review: (d) => `ทั้งสองคนจะกลับมาดูเรื่องนี้อีกครั้งวันที่ ${d}`, settles: 'ข้อนี้ตอบคำถาม', before: 'ใช้แทนข้อตกลงเดิม' };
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
  /** What an agent or a person has written about money, checked. */
  function read(list) {
    need(Array.isArray(list) && list.length <= 20, 'At most 20 amounts.');
    const rows = list.map((x) => {
      const what = oneLine(x.for, 120, 'What the amount is for'), currency = String(x.currency ?? '').toUpperCase(), every = x.every ?? 'once', amount = cents(Number(x.amount));
      need(Number.isFinite(amount) && amount > 0 && amount < 1e12, 'The amount is a number above zero.'); need(/^[A-Z]{3}$/.test(currency), 'Write the currency with three letters: USD, EUR, THB, IDR.'); need(every === 'once' || LONG[every], 'Say how often: once, day, week, month or year.');
      need(['me', 'them', 'both'].includes(x.by), 'Say who pays: your_side, contact or both.'); return { for: what, amount, currency, every, by: x.by, covers: optional(x.covers, 200, 'What it covers') ?? undefined, count: x.count === true || undefined };
    });
    need(new Set(rows.map((r) => named(r.for))).size === rows.length, 'Two amounts have the same name. Give each of them its own.'); return rows;
  }
  /** The same in words, for both people: each amount also for the other periods, and what it adds up to. */
  function words(rows, I, they, text) {
    if (!rows.length) return null; const L = tongue(text), total = new Map(), per = (m, u) => `${sum1(m.amount / LONG[m.every] * LONG[u], m.currency)} ${L.per[u]}`;
    const lines = rows.map((m) => { if (m.every !== 'once') { const s = total.get(m.currency) ?? { n: 0, v: 0 }; s.n += 1; s.v += m.amount / LONG[m.every]; total.set(m.currency, s); } return `- ${m.for}: ${sum1(m.amount, m.currency)} ${L.per[m.every]}${m.every === 'once' ? '' : L.about(['day', 'week', 'month'].filter((u) => u !== m.every).map((u) => per(m, u)).join(', '))}, ${L.by({ me: I, them: they, both: L.both }[m.by])}${m.covers ? `. ${L.covers}: ${m.covers}` : ''}`; });
    const all = [...total].filter(([, s]) => s.n > 1).map(([cur, s]) => `${L.all}: ${sum1(s.v * 7, cur)} ${L.per.week}, ${sum1(s.v * LONG.month, cur)} ${L.per.month}`), counted = rows.filter((m) => m.count).map((m) => m.for);
    return [L.money, ...lines, ...all, ...(counted.length ? [L.count(counted.join(', '))] : [])].join('\n');
  }
  const open = (s) => { const x = JSON.parse(db.open(s.body)); return { id: s.sid, key: x.k, amount: x.a, what: x.w, day: s.day, by: s.made_by, agent: s.made_agent ?? undefined, at: s.created_at, arrived: s.ok_at ?? undefined }; };
  const entries = (root, m, from, until) => db.all('SELECT * FROM spent WHERE root=? AND day>=? AND day<=? ORDER BY day, id', root, from, until).map(open).filter((x) => x.key === named(m.for)), total = (list) => cents(list.reduce((n, x) => n + x.amount, 0));
  /** Where a counted amount stands today, as this person sees it. */
  function state(r, m, who) {
    const today = dayOf(who), [from, until] = period(m.every, today), list = entries(r.root ?? r.eid, m, from, until), used = total(list);
    return { used, left: cents(m.amount - used), ...(m.every === 'once' ? {} : { from, until, days_left: Math.round((Date.parse(until) - Date.parse(today)) / DAY) }), entries: list.slice(-30).reverse().map(({ key, ...x }) => x) };
  }
  /** Something was spent: what is to be written down, the sentence both sides read, and whether it is time to say something. */
  function spend(r, rows, x, who, other, before1 = []) { // before1: what the same call has written down already
    const counted = rows.filter((m) => m.count); need(counted.length, 'Nothing is counted for this agreement. To count something, propose a new version with money and keep_count.', 409, 'not_counted');
    const m = x.for ? counted.find((y) => named(y.for) === named(x.for)) : counted.length === 1 ? counted[0] : null; need(m, `Say which amount it belongs to: ${counted.map((y) => `“${y.for}”`).join(', ')}.`);
    const v = cents(Number(x.amount)), today = dayOf(who), day = x.on ?? today, what = optional(x.what, 200, 'What it was') ?? undefined; need(Number.isFinite(v) && v !== 0 && Math.abs(v) < 1e12, 'The amount is a number, and not zero. For money that came back, or a correction: a negative one.');
    need(!x.currency || String(x.currency).toUpperCase() === m.currency, `“${m.for}” is counted in ${m.currency}. Convert it first, and say so in what.`); need(/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)), 'Write the day as year-month-day, for example 2027-05-04.'); need(day <= plus(today, 1), 'That day has not come yet.'); need(day > plus(today, -400), 'That is more than a year ago.');
    const [from, until] = period(m.every, day), list = [...entries(r.root ?? r.eid, m, from, until), ...before1.filter((y) => y.root === (r.root ?? r.eid) && y.k === named(m.for) && y.d >= from && y.d <= until).map((y) => ({ amount: y.a, by: who, day: y.d }))], twin = x.another === true ? null : list.find((y) => y.by !== who && y.amount === v && Math.abs(Date.parse(y.day) - Date.parse(day)) <= DAY);
    need(!twin, `${other}’s side has already written down ${sum1(v, m.currency)}${twin?.what ? ` (${twin.what})` : ''} for ${twin?.day}. If this is something else, send it again with another: true.`, 409, 'twice');
    const before = total(list), after = cents(before + v), current = m.every === 'once' || (today >= from && today <= until), mark = current ? MARKS.findLast((k) => before < k * m.amount && after >= k * m.amount) : undefined, left = Math.round((Date.parse(until) - Date.parse(today)) / DAY), togo = m.every === 'once' || m.every === 'day' ? '' : left === 0 ? ', on the last day' : `, with ${left} ${left === 1 ? 'day' : 'days'} to go`;
    return { put: { k: named(m.for), a: v, w: what, d: day }, mark, over: current && after > m.amount, line: `${m.for}: ${sum1(v, m.currency)}${what ? `, ${what}` : ''}${day === today ? '' : ` (${day})`}. That makes ${sum1(after, m.currency).replace(` ${m.currency}`, '')} of ${sum1(m.amount, m.currency)} ${current ? NOW[m.every] : `for ${label(m.every, from)}`}${mark !== undefined ? `${after > m.amount ? `, ${sum1(after - m.amount, m.currency)} more than planned` : ''}${togo}` : ''}` };
  }
  const put = (sid, root, pair, x, m) => db.run('INSERT OR IGNORE INTO spent(sid,pair_id,root,body,day,made_by,made_agent,created_at) VALUES(?,?,?,?,?,?,?,?)', sid, pair, root, db.seal(JSON.stringify({ k: x.k, a: x.a, w: x.w })), x.d, m.person_id, m.agent_name, now());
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
  return { named, read, words, state, spend, put, watch, twice, sweep };
}
