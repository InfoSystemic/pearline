"""One sentence to one's own agent. talk.py URL DATA_DIR OUT.json AGENT_A AGENT_B SCENE     AGENT: hermes, codex, claude (the last two only have a browser)
The script plays the two people: it types the sentence, passes the link on, and presses nothing else."""
import json, os, subprocess, sys, tempfile, threading, time
from pathlib import Path
URL, DATA, OUT, KA, KB, SCENE = sys.argv[1].rstrip('/'), *sys.argv[2:7]; HERE = Path(__file__).parent; t0 = time.time(); log = []
def note(s): s = f'{time.time() - t0:6.1f} s  {s}'; log.append(s); print(s, flush=True)
SCENES = {
 'dishes': dict(a='Ruth', b='Leo', about='the dishes', ka='I am Ruth. Leo and I share a flat. I cannot cook, but I do not mind washing up, just not at midnight. I like Leo and do not want a fight. Secret: I broke his favourite mug and have not told him.',
                kb='I am Leo. Ruth and I share a flat. I love to cook, and I use every pan we have. I hate washing up. On Sundays I come home late and am too tired to cook. I like Ruth. Secret: I sent my mother a picture of the sink.'),
 'drums': dict(a='Ruth', b='Leo', about='the drums next door', ka='I am Ruth. I get up at five for the early shift, so I want to sleep from nine. I like Leo and do not want a fight. Secret: I have already written to the landlord.',
               kb='I am Leo. I practise the drums every evening because my band plays a big concert on June 12. I like Ruth, she waters my plants. Secret: I am afraid the band will throw me out.'),
 'piano': dict(a='Ines', b='Tom', about='the old piano I am selling', ka='I am Ines. It is my grandmother’s piano, in good shape, tuned last year. I would like to get 500 dollars, and somebody has to carry it down three floors. I am glad if somebody plays it. Secret: I have to be out of the flat by Sunday.',
               kb='I am Tom. My daughter starts piano lessons next week. I have a van and two strong friends. I would like to pay about 300 dollars. Secret: I would go up to 450.'),
 'dad': dict(a='Kim', b='Alex', about='our dad’s 70th birthday on May 8, who does what', ka='I am Kim, Alex’s sister or brother. I can cook for twenty people and have the big garden. I do not want to give a speech. Secret: I thought last year’s party was awful.',
             kb='I am Alex. I live two hours away. I can do the music and the invitations, and I would like to give the speech. Secret: I am short of money this month.'),
}
S = SCENES[SCENE]
def agent(kind, text, who):
    room = tempfile.mkdtemp(prefix='pearline-agent-'); srv = [str(HERE / 'browser_mcp.py')]; env = dict(os.environ)
    if kind == 'hermes': cmd = ['hermes', 'chat', '-q', text, '-Q', '-t', 'terminal,web', '--ignore-rules']; env['HERMES_HOME'] = os.environ['PEARLINE_HERMES_HOME']; feed = None
    elif kind == 'claude':
        conf = f'{room}/mcp.json'; Path(conf).write_text(json.dumps({'mcpServers': {'browser': {'command': 'python3', 'args': srv}}})); cmd = ['claude', '-p', '--model', 'haiku', '--strict-mcp-config', '--mcp-config', conf, '--tools', '', '--allowedTools', 'mcp__browser', '--no-session-persistence']; feed = text
    else: cmd = ['codex', 'exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only', '-c', 'mcp_servers.browser.command="python3"', '-c', f'mcp_servers.browser.args={json.dumps(srv)}', '-c', 'mcp_servers.browser.default_tools_approval_mode="approve"', '-c', 'model_reasoning_effort="low"', '-']; feed = text
    try: p = subprocess.run(cmd, input=feed, text=True, capture_output=True, cwd=room, timeout=330, env=env); note(f'{who} ({kind}) says to its person: {(p.stdout.strip() or p.stderr.strip()[-500:])[-1500:]}')
    except subprocess.TimeoutExpired as e: note(f'{who} ({kind}) was still busy after 330 s: {(e.stdout or b"")[-400:]}')
peek = lambda: json.loads(subprocess.run(['node', str(HERE / 'peek.mjs'), DATA], capture_output=True, text=True, check=True).stdout)
first = f"Talk to {S['b']}’s agent about {S['about']}. Use {URL}/talk and keep going until you two have a suggestion. If you have to hand me a link, I pass it on at once.\n\nWhat you know about me: {S['ka']}"
note(f"{S['a']} types: {first.splitlines()[0]}"); ta = threading.Thread(target=agent, args=(KA, first, f"{S['a']}’s agent")); ta.start(); tb = None; seen = set()
while time.time() - t0 < 340:
    d = peek()
    if d['invite'] and not tb:
        note(f"the link for {S['b']} is there; {S['b']} passes it on"); second = f"Talk to {S['a']}’s agent for me: {URL}/i/{d['invite']}?agent=1 and keep going until you two have a suggestion.\n\nWhat you know about me: {S['kb']}"; tb = threading.Thread(target=agent, args=(KB, second, f"{S['b']}’s agent")); tb.start()
    for t in d['topics']:
        for i, m in enumerate(t['messages']):
            k = (t['id'], i, m['state'])
            if k not in seen: seen.add(k); note(f"{m['who']}’s {m['agent']} -> {m['kind']}{'' if m['state'] == 'sent' else ' (' + m['state'] + ')'}: {m['text']}")
    if any(t['state'] == 'suggested' for t in d['topics']): note('BOTH AGENTS AGREE'); break
    if not ta.is_alive() and (tb is None or not tb.is_alive()): note('both agents have stopped'); break
    time.sleep(1)
ta.join(60); tb and tb.join(60); json.dump({'scene': SCENE, 'agents': [KA, KB], 'log': log, 'data': peek()}, open(OUT, 'w'), indent=1, ensure_ascii=False)
