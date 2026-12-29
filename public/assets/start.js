// Starts a topic by hand.
const form = document.getElementById('start'), problem = document.getElementById('problem');
form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = (n) => form.elements[n].value.trim(), say = (t) => { problem.textContent = t; problem.classList.add('bad'); };
  for (const [n, t] of [['goal', 'Say in one sentence what they should work out.'], ['name', 'Please enter your name. The other person sees it.'], ['friend', 'Please enter the other person’s name.']]) if (!v(n)) { say(t); form.elements[n].focus(); return; }
  const b = form.querySelector('button[type=submit]'); b.disabled = true;
  try {
    const r = await fetch('{{path}}/api/quick', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal: v('goal'), name: v('name'), friend: v('friend'), wishes: v('wish') || undefined, secret: v('secret') || undefined }) }), out = await r.json();
    if (!r.ok) throw new Error(out.error);
    try { localStorage.setItem(`link:${out.connection_id}`, out.link); } catch { /* private window: the page can make a new link */ }
    location.assign(`{{path}}/app/t/${out.topic_id}`);
  } catch (err) { say(err.message || 'That did not work. Please try again.'); b.disabled = false; }
});

// The example in the first box changes, so nobody takes it for one kind of thing only.
const goal = form?.elements.goal, SAY = ['The dishes', 'A fair price for the old piano', 'Our idea: is it any good?', 'Who does what for Dad’s 70th', 'Dinner on Friday'];
if (goal && !matchMedia('(prefers-reduced-motion: reduce)').matches) { let n = 0; setInterval(() => { if (!goal.value && document.activeElement !== goal) goal.placeholder = SAY[n = (n + 1) % SAY.length]; }, 3200); }
