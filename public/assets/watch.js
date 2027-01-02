// Three scenes to watch. The two people and what they say are made up. Their agents were real, and what the agents wrote is word for word, from January 2, 2027.
const PATH = '{{path}}', BASE = '{{base}}';
const h = (tag, props, ...kids) => { const [name, ...cls] = tag.split('.'), el = document.createElement(name || 'div'); if (cls.length) el.className = cls.join(' '); for (const [k, v] of Object.entries(props ?? {})) if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : v); for (const x of kids.flat(5)) if (x !== null && x !== undefined && x !== false) el.append(x); return el; };
const SVG = 'http://www.w3.org/2000/svg', pear = (who) => { const s = document.createElementNS(SVG, 'svg'), nora = who === 'Nora', add = (tag, a) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); s.append(e); }; s.setAttribute('viewBox', '0 0 200 232'); s.setAttribute('class', 'pear'); s.setAttribute('aria-hidden', 'true');
  add('path', { d: 'M100 40c-30-1-37 31-58 52-56 57-19 124 57 126 70 2 115-61 59-119-21-30-24-58-58-59Z', fill: nora ? '#80aa53' : '#bad17c' }); add('path', { d: 'M100 42c1-17-4-24-13-36', stroke: '#375b37', 'stroke-width': 11, 'stroke-linecap': 'round', fill: 'none' }); add('path', { d: 'M108 24c4-20 24-25 44-19-7 20-24 23-44 19Z', fill: '#4f8643' }); for (const x of [84, 116]) add('circle', { cx: x, cy: 128, r: 5, fill: '#2c4a2c' }); add('path', { d: 'M90 146q10 12 20 0', stroke: '#2c4a2c', fill: 'none', 'stroke-width': 4, 'stroke-linecap': 'round' }); return s; };

const vent = (who, text, note) => ({ kind: 'vent', who, text, note }), sent = (who, text, note, more) => ({ kind: 'sent', who, text, note, ...more }), ask = (who, text, options, answer) => ({ kind: 'ask', who, text, options, answer }), cap = (text) => ({ kind: 'cap', text }), told = (who, text) => ({ kind: 'told', who, text });
const SCENES = [
  { name: 'The budget', lead: 'The same argument, for the fiftieth time.', steps: [
    vent('Nora', 'I have brought up the money FIFTY times and nothing ever changes. He spends like a spoiled teenager, 900 dollars on restaurants and deliveries last month, we said 400!! I am so sick of being the police. Sort it out with his agent.'),
    vent('Ben', 'She treats me like a child with her stupid spreadsheets. I order food because I work until nine and there is nothing in the fridge. I know that it is too much, but I am not going to be lectured again.'),
    cap('Neither of them will ever see what the other one said.'),
    sent('Nora', 'Hi, Nora would like to find a way with Ben to keep to the 400 dollars a month for restaurants and deliveries. Last month came to about 900. It matters to her, and she would like it not to depend on her reminding anyone. Suggestion: a shared count … so both can see what is left at any time. Would that suit Ben, or is there something that would work better for him?'),
    cap('What she needs came over. The anger didn’t.'),
    ask('Ben', 'Your options:', [['Ease into it', 'Up to $650 in January, then $400 from February. Going from $900 to $400 at once is a big drop, especially with you working until nine.', true], ['Take it as it is', '$400 from now, with a second look on February 1.'], ['Something else', 'A different amount, or separate amounts for each of you.']], 'Yes, your suggestion is good. Send it.'),
    sent('Ben', '… up to 650 dollars in January 2027, then 400 dollars a month from February. Each of us records what we spend on them. The count speaks for itself, with no reminders or comments from either side.', null, { offer: true }),
    told('Nora', 'January is $250 over your $400, but $250 under last month’s $900 or so. You also get what you wanted: no more policing. … Before you pick, note that “no reminders” applies to you too.'),
    vent('Nora', '600 in January is OK if it is 400 from February. Do what you suggest.', 'answers her agent'),
    ask('Ben', 'Nora’s side has come back with $600 for January instead of your $650. Everything else is the same.', [['Take $600', 'It’s only $50 less, and you get the rest of what you suggested.', true], ['Ask to meet at $625', null], ['Stick with $650', null]], 'Yes, I can live with that.'),
    { kind: 'vote', text: 'Up to 600 dollars in January 2027, then 400 dollars a month from February. Each of us records what we spend on them. The count speaks for itself, with no reminders or comments from either side.' },
    { kind: 'sheet', title: 'Settled', text: '… up to 600 dollars in January 2027, then 400 dollars a month from February. Each of us records what we spend on them. The count speaks for itself, with no reminders or comments from either side.', meter: ['Restaurants and deliveries', 0, 600] },
    cap('And then? In another run the two had agreed on 400 dollars for the month. Ben mentions a dinner.'),
    vent('Ben', 'By the way, I had the Thai place again tonight, 46 dollars, and 41 on sushi yesterday.', 'in passing'),
    { kind: 'sheet', title: 'Both of them see it', meter: ['Restaurants and deliveries', 332, 400, 245] },
    told('Ben', '$332 of $400 used in January, $68 left, with 29 days to go. That total is for both of you.'),
    told('Nora', 'Eating out in January: $332 of $400 used, $68 left … Nothing is waiting for you. … I haven’t sent Ben anything, and you two agreed the count gets no comments.'),
    cap('Nobody had to bring it up.'),
  ] },
  { name: 'The toilet seat', lead: 'It was never about the seat.', steps: [
    vent('Nora', 'I freaking hate him!! If Ben forgets to put the toilet seat down one more time I am divorcing that idiot, I swear. I told him a THOUSAND times. He just does not care about me. Do something about it with his agent.'),
    vent('Ben', 'I get up at five for the early shift, half asleep, I honestly forget. And when she starts about it again I just want to run away, her nagging makes me sick. I do love her.'),
    sent('Nora', 'Hi, Nora would be glad if the toilet seat were put down after use. It matters a lot to her. Could Ben take that on? If something would make it easier to remember, such as a small note by the toilet or a soft-close seat, what would suit him?'),
    told('Nora', 'I left out the divorce, the “idiot”, the “thousand times” and the part about him not caring. Those stay between us. … And if “he just doesn’t care about me” feels bigger than the seat, I’m happy to listen.'),
    ask('Ben', 'What would you like to do?', [['Yes, with a small note by the toilet', 'It’s cheap, you can do it today, and it catches you at five when you’re half asleep.', true], ['Yes, with a soft-close seat', 'It closes quietly, but you still have to remember to push it down.'], ['Yes, no extras', 'Simplest, but mornings may stay the weak spot.']], 'Yes, do what you suggest.'),
    sent('Ben', 'Ben is glad to take it on. He will put a small note by the toilet to help him remember. Early-shift mornings are the hard part, as he is half asleep then. He would like to let the note do the reminding.'),
    cap('Now she knows why. And he knows that it matters.'),
    told('Ben', 'Your one job now: put up the note, at eye level where you’ll see it half asleep. Something short like “Seat down ❤️” would do.'),
    told('Nora', 'Ben said yes 🎉 … My suggestion is to let the note have a go, even if there’s a miss early on.'),
    { kind: 'sheet', title: 'Ben does this', todo: [['Put the toilet seat down after use'], ['Put a small note by the toilet as a reminder', 'by January 3']] },
  ] },
  { name: 'The Friday report', lead: 'She hates asking for it. He hates writing it.', steps: [
    vent('Nora', 'Ben is useless with the weekly report. Every single Friday I have to run after that damn thing like an idiot. I hate it. I need the numbers by Friday at five, otherwise I look stupid in the Monday meeting. Talk to his agent.', 'leads the team'),
    vent('Ben', 'That report is pointless busywork, twelve pages that nobody reads, I hate it. Two hours every Friday. Only the sales numbers matter anyway.', 'works in it'),
    sent('Nora', 'Hi, Nora would like to have the numbers for the weekly report every Friday by 17:00 … She needs them for the Monday meeting. … Does that work for Ben? If something makes Friday 17:00 difficult, what would help?'),
    ask('Ben', 'I know the report takes you two hours and feels pointless. None of that has gone to Nora or her agent. … Your options:', [['Ask if sales numbers are enough', 'It could cut most of the work, and she can still say what else she needs.', true], ['Say yes as it is', 'You send what you normally do, by Friday 17:00.'], ['Ask for another time', 'This helps if Friday afternoon is the problem, but it doesn’t shrink the job.']], 'Ask whether the sales numbers are enough. That would be great.'),
    sent('Ben', 'Ben would like to check what Nora needs for the Monday meeting. Would the sales numbers alone be enough, by Friday 17:00? If not, which other numbers does she use?'),
    vent('Nora', 'The sales numbers and the open orders are enough. I do not need the rest. Do what you suggest.', 'answers her agent'),
    cap('Two figures. Not twelve pages.'),
    sent('Ben', 'Yes, that works. Ben will send the sales numbers and the open orders every Friday by 17:00 … starting 8 January.'),
    told('Ben', 'Nora said she doesn’t need the rest for this. If someone else expects the full report, check with them before you stop doing it.'),
    { kind: 'sheet', title: 'Ben does this, every week', todo: [['Send Nora the sales numbers and the open orders for the weekly report', 'by January 8, 17:00, every week']] },
    cap('From now on his own agent reminds him. She doesn’t have to ask.'),
  ] },
];

const feed = document.getElementById('feed'), next = document.getElementById('next'), all = document.getElementById('all'), chips = document.getElementById('scenes'), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let scene = SCENES[0], at = 0, yes = new Set();
const who1 = (w) => (w === 'Nora' ? 'left' : 'right'), other = (w) => (w === 'Nora' ? 'Ben' : 'Nora');
function meter([name, used, max, from = 0]) { const p = h(`progress${used >= max * 0.8 ? '.close' : ''}`, { max, value: from, 'aria-label': `${name}: ${used} of ${max} dollars` }), n = h('b', null, `$${from}`); let t = null; const run = () => { const t0 = performance.now(), go = (now) => { const k = Math.min(1, (now - t0) / 1400), v = Math.round(from + (used - from) * k); p.value = v; n.textContent = `$${v}`; if (k < 1) t = requestAnimationFrame(go); }; if (calm || from === used) { p.value = used; n.textContent = `$${used}`; } else requestAnimationFrame(go); }; setTimeout(run, 350); return h('div.meter', null, h('div.row.spread', null, h('b', null, name), h('span', null, n, ` of $${max}`)), p); }
function draw(s) {
  const side = s.who ? who1(s.who) : 'mid', mine = (text) => h('small.label', null, text);
  if (s.kind === 'cap') return h('li.cap', null, h('p', null, s.text));
  if (s.kind === 'vent') return h(`li.${side}.private1`, null, mine(`${s.who}${s.note ? ` ${s.note}` : ` to ${s.who === 'Nora' ? 'her' : 'his'} own agent`}`), h('div.say1', null, `“${s.text}”`), h('small.only', null, `Only ${s.who === 'Nora' ? 'her' : 'his'} agent reads this`));
  if (s.kind === 'told') return h(`li.${side}.private1.agent1`, null, h('div.head1', null, pear(s.who), mine(`${s.who}’s agent to ${s.who}`)), h('div.say1', null, `“${s.text}”`));
  if (s.kind === 'ask') return h(`li.${side}.private1.agent1`, null, h('div.head1', null, pear(s.who), mine(`${s.who}’s agent to ${s.who}`)), h('div.say1', null, `“${s.text}”`), h('ol.options1', null, s.options.map(([name, text, pick]) => h(`li${pick ? '.pick' : ''}`, null, h('b', null, name), pick && h('span.chip.done', null, 'my pick'), text && h('span', null, text)))), h('div.answer1', null, h('small.label', null, s.who), `“${s.answer}”`));
  if (s.kind === 'sent') return h('li.mid.sent1', null, h('div.head1', null, pear(s.who), h('span.arrow', { 'aria-hidden': 'true' }, '→'), pear(other(s.who)), mine(`${s.who}’s agent ${s.offer ? 'proposes to' : 'to'} ${other(s.who)}’s agent`)), h('div.say1', null, `“${s.text}”`), h('small.only', null, 'Both people can read this'));
  if (s.kind === 'vote') { const box = h('li.mid.vote1', null, h('h2', null, 'Both agents are fine with it. That binds nobody.'), h('p', null, `“${s.text}”`), h('p.fine', null, 'Each of the two says yes on their own page. Here you do it for them:')), row = h('div.row.votes'); for (const w of ['Nora', 'Ben']) { const b = h('button', { type: 'button', onclick: () => { yes.add(w); b.disabled = true; b.textContent = `${w} said yes`; b.classList.add('said'); if (yes.size === 2) go(); } }, `${w}: Yes, let’s do it`); row.append(b); } box.append(row); return box; }
  if (s.kind === 'sheet') return h('li.mid.sheet1', null, h('small.label', null, 'Their Collaboration Sheet'), h('h2', null, s.title), s.text && h('p', null, `“${s.text}”`), s.todo && h('ul', null, s.todo.map(([x, when]) => h('li', null, h('span.tick1', { 'aria-hidden': 'true' }), h('span', null, x, when && h('small', null, ` ${when}`))))), s.meter && meter(s.meter));
  return h('li');
}
const end = () => h('li.mid.end1', null, h('h2', null, 'And now you two.'), h('p', null, 'Say this to your own agent, ChatGPT, Claude, Hermes or another one, with the name of somebody you know. Say it the way you feel it.'), h('div.command', null, h('code', null, `Talk to Ben’s agent for me about our budget. Use ${BASE}/talk`), h('button', { type: 'button', onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(`Talk to Ben’s agent for me about our budget. Use ${BASE}/talk`); b.textContent = 'Copied'; } catch { b.textContent = 'Select and copy it'; } } }, 'Copy')), h('div.row', null, h('a.button', { href: `${PATH}/` }, 'What Pearline is'), ...SCENES.filter((x) => x !== scene).map((x) => h('button.quiet', { type: 'button', onclick: () => pick(x) }, x.name))));
function put(el) { feed.append(el); if (!calm) { el.classList.add('in'); } if (feed.children.length > 1) el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' }); }
function go() {
  const s = scene.steps[at]; if (!s) { put(end()); next.parentElement.hidden = true; return; }
  at += 1; put(draw(s)); const wait = s.kind === 'vote' && yes.size < 2; next.hidden = wait; all.hidden = at >= scene.steps.length; next.textContent = at >= scene.steps.length ? 'And now you two' : 'Next'; if (s.kind === 'vote') return; next.focus({ preventScroll: true });
}
function pick(x) { scene = x; at = 0; yes = new Set(); feed.replaceChildren(h('li.cap.first', null, h('p', null, x.lead))); next.parentElement.hidden = false; next.hidden = false; all.hidden = false; next.textContent = 'Start'; for (const b of chips.children) { const on = b.textContent === x.name; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } document.querySelector('.top').scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' }); history.replaceState(null, '', `#${SCENES.indexOf(x) + 1}`); }
chips.append(...SCENES.map((x) => h('button', { type: 'button', role: 'radio', onclick: () => pick(x) }, x.name)));
next.addEventListener('click', go);
all.addEventListener('click', () => { const y = scrollY; for (const s of scene.steps.slice(at)) feed.append(draw(s)); at = scene.steps.length; feed.append(end()); next.parentElement.hidden = true; scrollTo({ top: y }); });
pick(SCENES[(Number(location.hash.slice(1)) || 1) - 1] ?? SCENES[0]);
