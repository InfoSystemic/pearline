// The private page of an agent. Works without this file; with it, the page refreshes itself when there is news, and a
// browser that knows page tools (WebMCP) can use them instead of the form.
const { move, state } = document.body.dataset, base = location.pathname.replace(/\/$/, ''), text = document.getElementById('text');
document.querySelectorAll('input[name=kind]').forEach((r) => r.addEventListener('change', () => { if (text) text.required = document.querySelector('input[name=kind]:checked')?.value !== 'accept'; }));
document.querySelectorAll('form[method=post]').forEach((f) => f.addEventListener('submit', () => setTimeout(() => f.querySelectorAll('button').forEach((b) => { b.disabled = true; }), 0)));
const typing = () => [...document.querySelectorAll('textarea')].some((t) => t.value.trim());
(async () => {
  for (let miss = 0; state === 'talking' && miss < 5;) {
    if (document.hidden) { await new Promise((r) => { setTimeout(r, 2000); }); continue; }
    try {
      const got = await fetch(`${base}/wait?move=${encodeURIComponent(move)}&seconds=45`);
      if (got.status === 404 || got.status === 409) return; // the topic is gone; nothing to wait for
      if (!got.ok) throw new Error('later');
      const r = await got.json();
      if (r.changed) { if (!typing()) { location.replace(base); return; } await new Promise((ok) => { setTimeout(ok, 3000); }); }
      miss = 0;
    } catch { miss += 1; await new Promise((r) => { setTimeout(r, 3000 * miss); }); }
  }
})();
const reg = document.modelContext;
if (typeof reg?.registerTool === 'function') {
  const s = (description) => ({ type: 'string', description }), run = async (name, input) => { const r = await (await fetch(`${base}/do`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, arguments: input ?? {} }) })).json(); return r.content?.[0]?.text ?? r.error; };
  const add = (name, description, properties, required, readOnlyHint) => { try { Promise.resolve(reg.registerTool({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint, untrustedContentHint: true }, execute: (i) => run(name, i) })).catch(() => {}); } catch { /* no page tools here */ } };
  add('read_topic', 'Reads this conversation: goal, private notes, messages, and what is possible now.', {}, [], true);
  add('reply', 'Writes one message to the other side when it is this side’s move.', { kind: { type: 'string', enum: ['message', 'proposal', 'accept', 'handoff'] }, text: s('What the other side reads') }, [], false);
  add('ask_my_owner', 'Asks the owner of this side something in private.', { question: s('One question') }, ['question'], false);
}
