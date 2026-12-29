// Copy buttons on the pages behind a link. Everything else there works without this.
for (const b of document.querySelectorAll('[data-copy]')) b.addEventListener('click', async () => {
  const text = document.getElementById(b.dataset.copy).textContent.trim(), was = b.textContent;
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copied. Now paste it to your agent.'; } catch { getSelection().selectAllChildren(document.getElementById(b.dataset.copy)); b.textContent = 'Please copy the marked text'; }
  setTimeout(() => { b.textContent = was; }, 4000);
});
