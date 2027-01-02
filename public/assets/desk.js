// Copy buttons on the pages behind a link. Everything else there works without this. On a phone there is one more: the phone's own menu, in which people find
// the app their agent lives in.
for (const b of document.querySelectorAll('[data-share]')) if (navigator.share && matchMedia('(pointer:coarse)').matches) {
  b.hidden = false; document.querySelector('[data-copy]')?.classList.add('quiet');
  b.addEventListener('click', () => { navigator.share({ text: document.getElementById(b.dataset.share).textContent.trim() }).catch(() => {}); });
}
for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', async () => {
  const text = document.getElementById(b.dataset.copy).textContent.trim(), was = b.textContent;
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copied. Now paste it to your agent.'; } catch { getSelection().selectAllChildren(document.getElementById(b.dataset.copy)); b.textContent = 'Please copy the marked text'; }
  setTimeout(() => { b.textContent = was; }, 4000);
});
