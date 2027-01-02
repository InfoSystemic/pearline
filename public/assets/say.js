// The sentence for one's own agent. The two gaps can be changed; what is copied is plain text. Also used by the page infosystemic.com/pearline/.
(() => {
  const at = (id) => document.getElementById(`pl-${id}`), name = at('name'), about = at('about'), button = at('copy'), was = button?.textContent; let touched = false, i = 0;
  if (!button) return;
  const one = (e, other) => e.textContent.replace(/\s+/g, ' ').trim().slice(0, 200) || other, owned = (n) => (/s$/i.test(n) ? `${n}’` : `${n}’s`);
  for (const g of [name, about]) {
    if (!g.isContentEditable) g.contentEditable = 'true';
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); (g === name ? about : button).focus(); } });
    g.addEventListener('focus', () => getSelection().selectAllChildren(g)); g.addEventListener('input', () => { touched = true; });
  }
  const PAIRS = [['Leo', 'the dishes'], ['Tom', 'the old piano'], ['Sam', 'our idea'], ['Kim', 'Dad’s 70th'], ['Alex', 'dinner on Friday']];
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setInterval(() => { if (touched || [name, about].includes(document.activeElement)) return; i = (i + 1) % PAIRS.length; [name.textContent, about.textContent] = PAIRS[i]; }, 3000);
  const words = () => `Talk to ${owned(one(name, 'Leo'))} agent about ${one(about, 'dinner')}. ${one(at('use'), '')}`;
  if (navigator.share && matchMedia('(pointer:coarse)').matches) { // a phone: its own menu leads to the app the agent lives in
    const give = button.cloneNode(); give.removeAttribute('id'); give.textContent = 'Give it to my agent'; button.before(give, ' '); give.addEventListener('click', () => { touched = true; navigator.share({ text: words() }).catch(() => {}); });
  }
  button.addEventListener('click', async () => {
    const text = words(); touched = true;
    try { await navigator.clipboard.writeText(text); button.textContent = 'Copied. Now paste it to your agent'; } catch { button.textContent = text; }
    setTimeout(() => { button.textContent = was; }, 6000);
  });
})();
