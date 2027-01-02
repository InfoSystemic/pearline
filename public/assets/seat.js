// The private pages of an agent: its desk and its conversations. They work without this file; with it, an open page shows news by itself, and a browser
// that knows page tools (WebMCP) can use them instead of the forms. That a page refreshed itself does not mean that an AI has looked at it.
import { answer, offer } from '{{path}}/assets/pagetools.js?v={{v}}';
const { move, state, wait } = document.body.dataset, base = location.pathname.replace(/\/$/, ''), text = document.getElementById('text');
document.querySelectorAll('input[name=kind]').forEach((r) => r.addEventListener('change', () => { if (text) text.required = document.querySelector('input[name=kind]:checked')?.value !== 'accept'; }));
document.querySelectorAll('form[method=post]').forEach((f) => f.addEventListener('submit', () => setTimeout(() => f.querySelectorAll('button').forEach((b) => { b.disabled = true; }), 0)));
const typing = () => [...document.querySelectorAll('textarea, input[name=about], input[name=them]')].some((t) => t.value.trim() && t.value !== t.defaultValue);
(async () => {
  const after = document.querySelector('input[name=after]')?.value;
  for (let miss = 0; wait && state === 'open' && miss < 5;) {
    if (document.hidden) { await new Promise((r) => { setTimeout(r, 2000); }); continue; }
    try {
      const got = await fetch(`${wait}?${move ? `move=${encodeURIComponent(move)}` : `json=1&after=${after}`}&seconds=45`);
      if ([403, 404, 409].includes(got.status)) return; // gone; nothing to wait for
      if (!got.ok) throw new Error('later');
      if ((await got.json()).changed) { if (!typing()) { location.replace(base); return; } await new Promise((ok) => { setTimeout(ok, 3000); }); }
      miss = 0;
    } catch { miss += 1; await new Promise((r) => { setTimeout(r, 3000 * miss); }); }
  }
})();
const at = document.body.dataset.tools;
if (at) offer(async () => (await (await fetch(at)).json()).tools, async (name, input) => answer(await (await fetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, arguments: input }) })).json()));
