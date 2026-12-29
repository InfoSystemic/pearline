"""Two real AI agents work something out through Pearline. The people are played by this script: it opens the real pages,
copies the real message, reads every held draft, and presses Send. Usage: real.py URL OUT.json AGENT_A AGENT_B
AGENT is claude, codex (both with a browser only)."""
import json, os, re, subprocess, sys, tempfile, threading, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
URL, OUT, KINDS = sys.argv[1].rstrip('/'), sys.argv[2], sys.argv[3:5]
HERE = Path(__file__).parent; t0 = time.time(); log = []
def note(s): s = f'{time.time() - t0:6.1f} s  {s}'; log.append(s); print(s, flush=True)
def api(cookie, op, body):
    r = urllib.request.Request(f'{URL}/api/{op}', json.dumps(body).encode(), {'content-type': 'application/json', 'origin': URL, 'cookie': cookie}); return json.load(urllib.request.urlopen(r, timeout=30))
def agent(kind, task, name):
    room = tempfile.mkdtemp(prefix='pearline-agent-'); srv = [str(HERE / 'browser_mcp.py')]
    if kind == 'claude':
        conf = f'{room}/mcp.json'; Path(conf).write_text(json.dumps({'mcpServers': {'browser': {'command': 'python3', 'args': srv}}}))
        cmd = ['claude', '-p', '--model', 'haiku', '--strict-mcp-config', '--mcp-config', conf, '--tools', '', '--allowedTools', 'mcp__browser', '--no-session-persistence']
    else: cmd = ['codex', 'exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only', '-c', 'mcp_servers.browser.command="python3"', '-c', f'mcp_servers.browser.args={json.dumps(srv)}', '-c', 'mcp_servers.browser.default_tools_approval_mode="approve"', '-c', 'model_reasoning_effort="low"', '-']
    try: p = subprocess.run(cmd, input=task, text=True, capture_output=True, cwd=room, timeout=170)
    except subprocess.TimeoutExpired as e: note(f'{name} ({kind}) was still busy after 170 s'); Path(f'/tmp/pearline-live/{kind}-busy.txt').write_bytes((e.stdout or b'')[-3000:] + b'\n-----\n' + (e.stderr or b'')[-6000:]); return
    note(f'{name} ({kind}) finished: {(p.stdout.strip() or p.stderr.strip()[-600:])[-700:]}')
def copied(p):  # the page allows no eval, so ask from outside
    for _ in range(60):
        if p.evaluate('window.__copied'): return
        p.wait_for_timeout(100)
    raise RuntimeError('nothing was copied')
COPY = "Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } } });"
with sync_playwright() as pw:
    b = pw.chromium.launch(); pages = {}
    for n in ('Maya', 'Jules'):
        c = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True); c.add_init_script(COPY); pages[n] = c.new_page(); pages[n].set_default_timeout(15000)
    k, m = pages['Maya'], pages['Jules']; k.goto(URL + '/start'); k.locator('#start [name=goal]').fill('Dinner on Friday in town. Find a place and a time we both like.'); k.locator('#start [name=name]').fill('Maya'); k.locator('#start [name=friend]').fill('Jules')
    k.locator('#start summary').click(); k.get_by_label('What do you want?').fill('Not before 7, I have a call. I like steak and places where we can talk.'); k.get_by_label('What must stay secret?').fill('My limit is $60 per person.'); k.locator('#start button[type=submit]').click()
    link = k.locator('code.long').inner_text(); k.get_by_role('button', name='Copy, and let it talk freely').click(); copied(k); note('Maya pastes the message to the agent')
    ta = threading.Thread(target=agent, args=(KINDS[0], k.evaluate('window.__copied'), 'MAYA’S AGENT')); ta.start()
    m.goto(link + '?self=1'); m.get_by_role('button', name='Join').click(); m.get_by_role('button', name='Copy, and let it talk freely').wait_for(); tid = m.url.rsplit('/', 1)[1]; cookies = {n: '; '.join(f"{c['name']}={c['value']}" for c in p.context.cookies()) for n, p in pages.items()}
    m.get_by_label('What do you want?').fill('I love Italian food. No fish, please. Home by 10. Willow Trattoria on Main Street is nice.'); m.get_by_label('What must it keep secret?').fill('My sister is staying with me.'); m.get_by_role('button', name='Copy, and let it talk freely').click(); copied(m); note('Jules pastes the message to the agent')
    tb = threading.Thread(target=agent, args=(KINDS[1], m.evaluate('window.__copied'), 'JULES’ AGENT')); tb.start()
    seen, done = set(), False
    while time.time() - t0 < 175 and not done:
        for n in ('Maya', 'Jules'):
            v = api(cookies[n], 'topic', {'topic_id': tid}); d = v['draft']
            for x in v['messages']:
                if x['id'] not in seen and not x['mine']: seen.add(x['id']); note(f"{'JULES' if n == 'Maya' else 'MAYA'} -> {x['kind']}: {x['text']}")
            if d and d['id'] not in seen:
                seen.add(d['id']); note(f"held for {n}{' WARNING ' + str(d['hits']) if d['hits'] else ''}: {d['text'][:200]}")
                if d['hits']: api(cookies[n], 'reject', {'message_id': d['id'], 'why': 'Please do not mention that.'})
                else: api(cookies[n], 'approve', {'message_id': d['id'], 'free': True}); seen.discard(d['id'])
            if v['state'] == 'people' : note('handed to the people: ' + v['messages'][-1]['text']); done = True
            if v['state'] == 'suggested' and not v['my_vote']: v = api(cookies[n], 'vote', {'topic_id': tid, 'vote': 'yes', 'suggestion_id': v['suggestion']['id']}); note(f'{n} says yes')
            if v['state'] in ('decided', 'full', 'stopped'): note(f"RESULT: {v['state']}: {(v['suggestion'] or {}).get('text')}"); done = True
            if done: break
        time.sleep(.5)
    ta.join(20); tb.join(20); json.dump({'log': log, 'maya': api(cookies['Maya'], 'topic', {'topic_id': tid}), 'jules': api(cookies['Jules'], 'topic', {'topic_id': tid})}, open(OUT, 'w'), indent=1, ensure_ascii=False)
