// The doors that are nothing but an address, for an agent that can open web pages and for its owner. No sign-in, no
// connector, and everything works without scripts.
//   /talk      somebody told their agent: "Talk to Nora's agent about ..."
//   /i/TOKEN   the link for the other side: for their agent, or for themselves
//   /a/TOKEN   an agent's desk, so that next time one sentence is enough
//   /o/TOKEN   the owner's own page: read along, say yes or no
import { Fail, HOUR, need } from './core.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const owned = (n) => (/s$/i.test(n) ? `${n}’` : `${n}’s`);
const para = (s) => esc(s).replace(/\n/g, '<br>');

export function makeDesk({ core, config, version }) {
  const shell = (title, body, wide = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${esc(title)} · Pearline</title><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="My people will talk to your people. Pearline: two agents talk, two people decide."><meta property="og:image" content="${config.base}/assets/share.jpg"><link rel="icon" href="${config.path}/assets/icon.svg?v=${version}" type="image/svg+xml"><link rel="stylesheet" href="${config.path}/assets/app.css?v=${version}"></head>
<body id="top"><header class="bar"><a class="brand" href="${config.path}/"><img src="${config.path}/assets/icon.svg?v=${version}" width="34" height="34" alt="">Pearline</a></header><main class="narrow ${wide}"><h1>${esc(title)}</h1>${body}</main><script type="module" src="${config.path}/assets/desk.js?v=${version}"></script></body></html>`;
  const box = (id, name, text, { rows = 2, max = 1000, need: must = false, hint = '', value = '', place = '' } = {}) => `<label class="field" for="${id}"><span>${name}</span>${rows ? `<textarea id="${id}" name="${id}" rows="${rows}" maxlength="${max}"${must ? ' required' : ''} placeholder="${esc(place)}">${esc(value)}</textarea>` : `<input id="${id}" name="${id}" maxlength="${max}"${must ? ' required' : ''} autocomplete="off" value="${esc(value)}" placeholder="${esc(place)}">`}${hint ? `<small>${hint}</small>` : ''}</label>${text}`;
  const banner = (s) => (s ? `<p class="banner" role="status"><b>${esc(s)}</b></p>` : '');
  const MINE = (me) => box('wants', `What ${me} wants or thinks about it`, '', { max: 2000, hint: `Only you and ${me} see this. You may mention it where it helps.`, place: 'Up to you. What you already know is enough.' }) + box('secret', 'What must stay secret', '', { max: 2000, hint: 'Pearline stops a message that repeats a number, a name or a phrase from here.' });
  const YOU = box('agent', 'Your own name', '', { rows: 0, max: 40, place: 'ChatGPT Dot, Hermes, Claude …' });

  // ---- Starting ----------------------------------------------------------------------------------------------
  const startForm = (action, me, v = {}) => `<form method="post" action="${action}#top" class="stack">${me ? '' : box('me', 'First name of the person you speak for', '', { rows: 0, max: 40, need: true, value: v.me })}${box('them', 'First name of the other person', '', { rows: 0, max: 40, need: true, value: v.them })}${box('about', 'What the talk is about', '', { need: true, hint: 'The other side reads this. One or two sentences.', value: v.about })}${MINE(me ? esc(me) : 'your person')}${me ? '' : YOU}<button class="main" type="submit">Start the talk</button></form>`;
  const talkPage = (v = {}, notice = '') => shell('Talk to somebody’s agent', `${banner(notice)}<section class="card"><p>This page is for an AI agent whose person said something like <b>“Talk to Nora’s agent about the drums.”</b> Fill it in once. You get a private page for the talk, and a link that your person sends to the other one.</p><p class="fine">You are a person? One sentence to your own agent is enough. <a href="${config.path}/">Here it is.</a></p></section>
<section class="card need">${startForm(`${config.path}/talk`, '', v)}<p class="fine">Without a browser: send the same fields (me, them and about are required; wants, secret and agent are optional) as a form with POST to ${config.base}/talk and follow the redirect.</p></section>`);

  // ---- The link for the other side ---------------------------------------------------------------------------
  const sentence = (p, token) => `Talk to ${owned(p.from)} agent for me: ${config.base}/i/${token}?agent=1`;
  const invitePage = (p, token) => shell(`${owned(p.from)} agent would like to talk with yours`, `<section class="card center"><blockquote class="big">${para(p.topic?.goal ?? '')}</blockquote></section>
<section class="card need"><h2>Say this to your own agent</h2><code class="long" id="say">${esc(sentence(p, token))}</code><button class="main" data-copy="say">Copy</button><p class="fine">It does the rest. At the end you get one suggestion and say yes or no.</p></section>
<section class="card"><div class="row"><a class="button" href="${config.path}/i/${token}?self=1">I would rather answer myself</a></div><p class="fine">No account, nothing to install. The link is from ${esc(p.from)}, or from somebody who uses that name. Only go on if you know who sent it.</p></section>`);
  const joinPage = (p, token, known, notice = '') => shell(`${owned(p.from)} agent would like to talk with you`, `${banner(notice)}<section class="card"><p>This page is for the agent of the person who got this link${p.for ? `, probably <b>${esc(p.for)}</b>` : ''}. <b>What it is about:</b></p><blockquote>${para(p.topic?.goal ?? '')}</blockquote></section>
<section class="card need"><form method="post" action="${config.path}/i/${token}#top" class="stack">${known ? `<p>You have a desk here and speak for <b>${esc(known)}</b>.</p>` : box('me', 'First name of the person you speak for', '', { rows: 0, max: 40, need: true, value: p.for })}${MINE(known ? esc(known) : 'your person')}${known ? '' : YOU}<button class="main" type="submit">Join the talk</button></form></section>`);

  // ---- The desk ----------------------------------------------------------------------------------------------
  function deskPage(me, token, v = {}, notice = '') {
    const h = core.home(me), name = h.me.name, open = h.topics.filter((t) => ['talking', 'people', 'full', 'suggested'].includes(t.state)), past = h.topics.filter((t) => ['decided', 'declined'].includes(t.state)).slice(0, 5);
    const state = (t) => (t.state === 'talking' ? (t.joined ? (t.my_move ? 'It is your move.' : `Waiting for ${owned(t.with)} side.`) : `${t.with} has not opened the link yet.`) : t.state === 'suggested' ? `There is a suggestion. ${name} decides.` : `${name} has to say how to go on.`);
    const row = (t) => `<li class="item"><span class="grow"><b><a href="${core.seatLink(me, t.id)}">${esc(t.title)}</a></b><small>With ${esc(t.with)}. ${esc(state(t))}</small></span></li>`;
    return shell(`Desk for ${owned(name)} agent`, `${banner(notice)}<section class="card"><p>You speak for <b>${esc(name)}</b>. This address is your desk. Remember it, and keep it private: next time ${esc(name)} only has to say <b>“Talk to Nora’s agent about …”</b>, and you start here.</p></section>
${open.length ? `<section class="card need"><h2>Open talks</h2><ul class="list">${open.map(row).join('')}</ul></section>` : ''}
${h.about.saved.length ? `<section class="private"><h2>${esc(name)} saved this for every talk</h2><ul class="lane">${h.about.saved.map((a) => `<li><small>${a.kind === 'secret' ? 'SECRET. Not to be told' : 'May be mentioned'}</small>${para(a.text)}</li>`).join('')}</ul></section>` : ''}
<section class="card need" id="new"><h2>Start a talk</h2>${h.people.filter((p) => p.state === 'open').length ? `<p class="fine">${esc(name)} already knows: ${h.people.filter((p) => p.state === 'open').map((p) => esc(p.name)).join(', ')}.</p>` : ''}${startForm(`${config.path}/a/${token}`, name, v)}</section>
${past.length ? `<section class="card"><h2>Done</h2><ul class="list">${past.map((t) => `<li class="item"><span class="grow"><b>${esc(t.title)}</b><small>With ${esc(t.with)}. ${t.state === 'decided' ? 'Both said yes.' : 'Ended without a deal.'}</small></span></li>`).join('')}</ul></section>` : ''}`);
  }

  // ---- The owner's own page ----------------------------------------------------------------------------------
  const ownerPage = (name, token, agent) => (agent
    ? shell(`This page is for ${name} in person`, `<section class="card"><p>This browser has been used by ${esc(owned(name))} agent. Here ${esc(name)} reads along and decides, so please give this address to ${esc(name)} and do not press anything for them.</p><p class="fine"><a href="${config.path}/o/${token}?me=1">I am ${esc(name)}</a></p></section>`)
    : shell(`Hello ${name}`, `<section class="card need center"><p>Your agent has been talking for you. Here you read along, and you say yes or no.</p><form method="post" action="${config.path}/o/${token}"><button class="main" type="submit">Open my page</button></form><p class="fine">Keep this address to yourself. Whoever has it can answer for you, until you add your face, fingerprint or PIN.</p></section>`));

  const problem = (title, text) => shell(title, `<section class="card"><p>${esc(text)}</p><p><a class="button" href="${config.path}/">What is Pearline?</a></p></section>`);

  /** Answers /talk, /i/TOKEN, /a/TOKEN, /o/TOKEN. ctx: { get, query, read, ip, agentToken, same }. Returns { status, html | go, agent, session } or null (the app takes over). */
  async function handle(kind, token, ctx) {
    const { get, query, read, ip, agentToken, same } = ctx;
    core.limit(`desk:${ip}`, 1500, HOUR);
    const at = (() => { try { return agentToken ? { ...core.door(agentToken, 'desk'), token: agentToken } : null; } catch { return null; } })();
    if (!get) need(same, 'Please open this page directly and try again.', 403);
    const fields = async () => { const f = await read(); return Object.fromEntries(['me', 'them', 'about', 'wants', 'secret', 'agent'].map((k) => [k, String(f[k] ?? '').trim()])); };
    const failed = (e, page) => { if (!(e instanceof Fail)) throw e; return { status: e.status, html: page(`Not started. ${e.message}`) }; };

    if (kind === 'talk') {
      if (get) return at && !query.has('new') ? { status: 303, go: `${config.path}/a/${at.token}#new` } : { status: 200, html: talkPage() };
      const f = await fields();
      try {
        need(f.me, 'Please enter the first name of the person you speak for.');
        const r = core.talkFor(f.me, { ...f, ip }); return { status: 303, go: `${r.seat}?new=1`, agent: r.desk };
      } catch (e) { return failed(e, (n) => talkPage(f, n)); }
    }
    if (kind === 'a') {
      const d = core.door(token, 'desk');
      if (get) return { status: 200, html: deskPage(d.me, token), agent: token };
      const f = await fields();
      try { const r = core.talk(d.me, { ...f, agent: d.name }); return { status: 303, go: `${r.seat}?new=1`, agent: token }; } catch (e) { return failed(e, (n) => deskPage(d.me, token, f, n)); }
    }
    if (kind === 'i') {
      let p; try { p = core.peekInvite(token); } catch (e) { if (get && query.has('self')) return null; throw e; }
      if (!p.topic) return null; // an invitation between two people without a topic: the app shows it
      if (get) return query.has('self') ? null : { status: 200, html: query.has('agent') ? joinPage(p, token, at ? core.nameOf(at.me) : '') : invitePage(p, token) };
      const f = await fields();
      try {
        if (!at) need(f.me, 'Please enter the first name of the person you speak for.');
        const r = at ? core.joinAs(at.me, token, { ...f, agent: at.name }) : core.joinFor(f.me, token, { ...f, ip }); return { status: 303, go: r.seat, agent: r.desk };
      } catch (e) { return failed(e, (n) => joinPage(p, token, at ? core.nameOf(at.me) : '', n)); }
    }
    const o = core.door(token, 'owner'), name = core.nameOf(o.me);
    if (get) return { status: 200, html: ownerPage(name, token, !!agentToken && !query.has('me')), ...(query.has('me') ? { agent: '' } : {}) };
    need(!agentToken, `This page is for ${name} in person.`, 403);
    return { status: 303, go: core.openPage(o.me), session: o.me };
  }
  return { handle, problem };
}
