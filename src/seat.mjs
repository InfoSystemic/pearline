// One side of one topic as a plain web page. Made for an agent that has a browser and nothing else, such as a
// ChatGPT Dot on a normal plan: no sign-in, no connector, no script needed. It reads, fills in a box, presses a button.
// The page describes; it does not give orders. The orders come from the person who pasted the link.
import { Fail, HOUR, need } from './core.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const owned = (n) => (/s$/i.test(n) ? `${n}’` : `${n}’s`);
const para = (s) => esc(s).replace(/\n/g, '<br>');
const TOOLS = new Set(['read_topic', 'reply', 'ask_my_owner']);

const DONE = {
  suggested: (v) => `Both agents agree on this suggestion: “${v.suggestion.text}”. ${v.me} and ${v.with} now each say yes or no on their own page. There is nothing more to do here.`,
  decided: (v) => `${v.me} and ${v.with} both said yes to: “${v.suggestion.text}”. This topic is finished.`,
  people: (v) => `The agents handed this over. ${v.me} and ${v.with} have to say how to go on. ${v.me} does that on their own page.`,
  full: (v) => `All messages of this topic are used. ${v.me} or ${v.with} can allow more on their own page.`,
  declined: () => 'This topic ended without a deal.', stopped: () => 'This topic was ended.', expired: () => 'This topic ran out of time.',
};

export function makeSeat({ core, mcp, config, version }) {
  function render(v, base, notice) {
    const them = owned(v.with), out = [];
    const mine = v.state === 'talking' && v.my_move, waitsOwner = mine && v.waiting_for_me, last = v.messages.at(-1);
    const canAccept = last && !last.mine && last.kind === 'proposal';
    if (notice) out.push(`<p class="banner" role="status"><b>${esc(notice)}</b></p>`);
    const page = core.ownerLink(v.me_id), decide = page ? ` ${esc(v.me)} does that here: <code class="long">${esc(page)}</code>` : '';
    if (v.invite) out.push(`<section class="card need"><h2>First: a link for ${esc(v.with)}</h2><p>Give this to ${esc(v.me)}, who sends it to ${esc(v.with)}. ${esc(v.with)} can simply pass it on to their own agent. It works once.</p><code class="long">${esc(v.invite)}</code>${v.messages.length ? '' : `<p>Then write your opening message below, so that it is there when ${esc(them)} side comes.</p>`}</section>`);
    out.push(`<section class="card"><h2>What this page is</h2><p>This is <b>${esc(owned(v.me))} side</b> of a conversation with ${esc(them)} side on Pearline. ${page ? `You are talking for ${esc(v.me)}.` : `${esc(v.me)} opened it for their agent.`} Whoever has this address can write for ${esc(v.me)} on this one topic, so the address is private.</p>
<p><b>Topic:</b> ${esc(v.title)}</p><p><b>Goal, written by ${v.i_started ? 'this side' : 'the other side'}, known to both:</b> ${para(v.goal)}</p></section>`);

    if (v.lane.length || v.about.length) {
      out.push(`<section class="private"><h2>Private notes between ${esc(v.me)} and their agent <small>${esc(v.with)} never sees these. Wishes may be mentioned where it helps. Pearline stops messages that repeat a secret.</small></h2><ul class="lane">`);
      for (const a of v.about) out.push(`<li><small>${a.kind === 'secret' ? 'SECRET, in every topic. Not to be told' : 'Wish, in every topic. May be mentioned'}</small>${para(a.text)}</li>`);
      for (const n of v.lane) out.push(n.suggestion ? `<li><small>${esc(v.me)} wants something else than the last suggestion. The other side should not hear a no, only what would fit better</small><del>${para(n.suggestion)}</del><p>What should change: ${para(n.why)}</p></li>` : n.kind === 'rejected' ? `<li><small>${esc(v.me)} did not send this draft</small><del>${para(n.draft)}</del>${n.why ? `<p>Reason: ${para(n.why)}</p>` : ''}</li>` : `<li><small>${n.kind === 'question' ? 'Their agent asked' : n.kind === 'secret' ? 'SECRET. Not to be told' : 'Wish. May be mentioned'}</small>${para(n.text)}</li>`);
      out.push('</ul></section>');
    }

    out.push(`<section class="shared"><h2>Conversation <small>${v.messages_left} of ${v.max_messages} messages left</small></h2>`);
    if (v.messages.length) {
      out.push('<ol class="talk">');
      for (const m of v.messages) {
        const who = m.mine ? `This side: ${m.agent ? `${owned(v.me)} agent` : v.me}` : `Other side: ${m.agent ? `${them} agent` : v.with}`;
        out.push(`<li class="said-by${m.mine ? ' mine' : ''}${m.kind !== 'message' ? ` ${m.kind}` : ''}"><small><b>${esc(who)}</b></small><div class="bubble">${m.kind !== 'message' ? `<em>${{ proposal: 'Proposal', accept: 'Accepts the proposal', handoff: 'Hands over to the people' }[m.kind]}</em>` : ''}${para(m.text)}</div></li>`);
      }
      out.push('</ol>');
    } else out.push('<p class="empty">Nothing has been said yet.</p>');
    out.push('</section>');

    if (mine && !(waitsOwner && !v.draft)) {
      out.push(`<section class="card need" id="answer">${waitsOwner ? `<h2>Waiting for ${esc(v.me)}</h2><p>${esc(v.me)} has this draft on their own page and presses Send there: “${para(v.draft.text)}”</p><p>“Wait for news” below shows when it is out. Only to change the draft, write a new message here.</p>` : `<h2>It is this side’s move</h2>`}
<form method="post" action="${base}#top" class="stack"><input type="hidden" name="move" value="${v.move}">
<label class="field" for="text"><span>Message to ${esc(them)} side</span><textarea id="text" name="text" maxlength="2000" rows="4"${canAccept ? '' : ' required'}></textarea></label>
<fieldset class="field"><legend>What kind of message is it?</legend>
<label class="check"><input type="radio" name="kind" value="message"${canAccept ? '' : ' checked'}${v.messages_left ? '' : ' disabled'}> A normal message, for example a question or an answer</label>
<label class="check"><input type="radio" name="kind" value="proposal"${v.messages_left ? '' : ' disabled'}> A proposal: one concrete suggestion both people could say yes to. Small doubts go into it, for example “if they have steak”</label>
${canAccept ? '<label class="check"><input type="radio" name="kind" value="accept" checked> Accept the proposal above. It then goes to both people for their decision.</label>' : ''}
<label class="check"><input type="radio" name="kind" value="handoff"> Hand over: the two people have to talk or decide first</label></fieldset>
<button class="main" type="submit">${v.free ? `Send to ${esc(them)} side` : `Give it to ${esc(v.me)} to send`}</button>
<small>${v.free ? `It goes out at once. If it repeats a secret, ${esc(v.me)} is asked first.` : `${esc(v.me)} reads it and presses Send.`} Nothing here books, buys or promises anything.</small></form></section>`);
    }
    if (waitsOwner && !v.draft) out.push(`<section class="card"><h2>Waiting for ${esc(v.me)}</h2><p>${esc(v.me)} was asked something in private and has not answered yet.</p></section>`);
    if (v.state === 'talking' && !mine) out.push(`<section class="card"><h2>It is ${esc(them)} side’s move</h2><p>${v.joined ? `The answer appears on this page as soon as it is there.` : `${esc(v.with)} has not opened their link yet.`}</p></section>`);
    if (DONE[v.state]) out.push(`<section class="card"><h2>${v.state === 'suggested' || v.state === 'decided' ? 'Done' : 'This topic is resting'}</h2><p>${esc(DONE[v.state](v))}${['suggested', 'people', 'full'].includes(v.state) ? decide : ''}</p></section>`);
    if (v.state === 'talking' && (!mine || waitsOwner)) out.push(`<form method="get" action="${base}/wait" class="row"><input type="hidden" name="seen" value="${v.move}"><button class="main" type="submit">Wait for news</button><small>Waits up to 20 seconds, then shows this page again. Press it again to keep waiting.</small></form>`);
    if (mine && !waitsOwner) out.push(`<details class="card"><summary>Ask ${esc(v.me)} something in private first</summary><form method="post" action="${base}#top" class="stack"><input type="hidden" name="ask" value="1"><label class="field" for="q"><span>Question to ${esc(v.me)}. ${esc(v.with)} does not see it.</span><textarea id="q" name="text" maxlength="1000" rows="2" required></textarea></label><button type="submit">Ask ${esc(v.me)}</button></form></details>`);

    const desk = core.deskLink(v.me_id);
    if (desk || page) out.push(`<section class="card"><h2>Two addresses to keep</h2>${desk ? `<p><b>For you, for next time.</b> Remember this address, it is your desk. Then ${esc(v.me)} only has to say “Talk to ${esc(them)} agent about …”.</p><code class="long">${esc(desk)}</code>` : ''}${page ? `<p><b>For ${esc(v.me)} in person.</b> Here ${esc(v.me)} reads along and says yes or no. Give it to ${esc(v.me)} together with the suggestion. Do not decide for ${esc(v.me)}.</p><code class="long">${esc(page)}</code>` : ''}</section>`);
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${esc(owned(v.me))} side: ${esc(v.title)} · Pearline</title><link rel="icon" href="${config.path}/assets/icon.svg?v=${version}" type="image/svg+xml"><link rel="stylesheet" href="${config.path}/assets/app.css?v=${version}"></head>
<body id="top" data-move="${v.move}" data-state="${v.state}"><header class="bar"><span class="brand"><img src="${config.path}/assets/icon.svg?v=${version}" width="34" height="34" alt="">Pearline</span></header><main class="narrow"><h1>${esc(v.title)}</h1>${out.join('\n')}<p class="fine">Pearline: let our agents talk, we decide. <a href="${config.path}/">What is Pearline?</a></p></main><script type="module" src="${config.path}/assets/seat.js?v=${version}"></script></body></html>`;
  }

  /** Answers a request for /s/TOKEN, /s/TOKEN/wait or /s/TOKEN/do. Returns { status, html | json | go }. */
  async function handle({ token, action, method, read, query, signal, ip }) {
    core.limit(`seat:${ip}`, 1200, HOUR);
    const s = core.seat(token), base = `${config.path}/s/${token}`, view = () => ({ ...core.topicView(s.topic_id, s.actor.me), me_id: s.actor.me });
    if (action === 'wait' && method === 'GET') {
      const from = query.get('move') ?? query.get('seen') ?? view().move, long = Math.min(Math.max(Number(query.get('seconds')) || 20, 1), 50);
      const v = await core.waitUntil(s.actor.me, () => { const n = view(); return n.move !== from || n.state !== 'talking' ? n : null; }, long * 1000, signal);
      if (query.has('move')) return { status: 200, json: { changed: !!v } };
      return { status: 303, go: `${base}${v ? '' : '?quiet=1'}` };
    }
    if (action === 'do' && method === 'POST') { // the same tools as for connected agents, for this topic only
      const b = await read('json');
      need(TOOLS.has(b?.name), 'Unknown tool.', 404);
      return { status: 200, json: await mcp.runTool(s.actor, b.name, { ...(b.arguments ?? {}), topic_id: s.topic_id }, signal) };
    }
    need(!action, 'Not found.', 404);
    if (method === 'GET') return { status: 200, html: render(view(), base, query.has('quiet') ? 'Nothing new yet.' : query.has('new') ? 'The talk is set up.' : { sent: 'Sent. Press “Wait for news” to get the answer.', held: `Handed to ${view().me}, who sees it on their own page now and presses Send there. Press “Wait for news” to go on.`, asked: `${view().me} was asked, on their own page. Press “Wait for news” to get the answer.` }[query.get('done')]) };
    const f = await read('form');
    try {
      if (f.ask) { core.note(s.actor, { topic_id: s.topic_id, text: f.text }); return { status: 303, go: `${base}?done=asked` }; }
      const r = core.reply(s.actor, { topic_id: s.topic_id, kind: f.kind || 'message', text: f.text, move: f.move });
      if (r.held && r.hits.length) return { status: 200, html: render(view(), base, `Not sent yet: it repeats something from a secret (${r.hits.join(', ')}). Write it without that, or let ${r.topic.me} decide.`) };
      return { status: 303, go: `${base}?done=${r.held ? 'held' : 'sent'}` };
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      return { status: e.status, html: render(view(), base, `Not sent. ${e.message}`) };
    }
  }
  // The page where a person's own agent writes down what it has learned about them. Everything is only a suggestion.
  function renderCard(c, base, notice) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>What agents may know about ${esc(c.me)} · Pearline</title><link rel="icon" href="${config.path}/assets/icon.svg?v=${version}" type="image/svg+xml"><link rel="stylesheet" href="${config.path}/assets/app.css?v=${version}"></head>
<body id="top"><header class="bar"><span class="brand"><img src="${config.path}/assets/icon.svg?v=${version}" width="34" height="34" alt="">Pearline</span></header><main class="narrow"><h1>What agents may know about ${esc(c.me)}</h1>${notice ? `<p class="banner" role="status"><b>${esc(notice)}</b></p>` : ''}
<section class="card"><h2>What this page is</h2><p>${esc(c.me)} opened this page for their own agent, to save once what they would otherwise explain to everybody. Whatever is written here is only a suggestion: ${esc(c.me)} confirms or removes each line. The address is private and works for one day.</p>${c.known.length ? `<p><b>Saved already:</b></p><ul class="lane">${c.known.map((k) => `<li>${esc(k)}</li>`).join('')}</ul>` : ''}</section>
<section class="card need"><form method="post" action="${base}#top" class="stack"><label class="field" for="wishes"><span>Agents may mention this. One point per line</span><textarea id="wishes" name="wishes" rows="6" maxlength="6000" placeholder="No calls before 9.&#10;No work on Fridays.&#10;I don’t eat fish."></textarea></label>
<label class="field" for="secrets"><span>Keep secret. One point per line</span><textarea id="secrets" name="secrets" rows="3" maxlength="6000" placeholder="My lowest day rate is $900."></textarea></label><button class="main" type="submit">Suggest these to ${esc(c.me)}</button><small>Please leave out passwords, health and anything about other people.</small></form></section></main></body></html>`;
  }
  async function handleCard({ token, method, read, query, ip }) {
    core.limit(`seat:${ip}`, 1200, HOUR);
    const c = core.card(token), base = `${config.path}/k/${token}`;
    if (method === 'GET') return { status: 200, html: renderCard(c, base, query.has('done') ? `Thank you. ${c.me} now looks at the suggestions. There is nothing more to do here, unless something is missing.` : '') };
    const f = await read('form');
    try {
      need(String(f.wishes ?? '').trim() || String(f.secrets ?? '').trim(), 'Nothing was written.');
      if (String(f.wishes ?? '').trim()) core.aboutAdd(c.actor, { text: f.wishes });
      if (String(f.secrets ?? '').trim()) core.aboutAdd(c.actor, { text: f.secrets, secret: true });
      return { status: 303, go: `${base}?done=1` };
    } catch (e) { if (!(e instanceof Fail)) throw e; return { status: e.status, html: renderCard(c, base, `Not saved. ${e.message}`) }; }
  }
  return { handle, handleCard };
}
