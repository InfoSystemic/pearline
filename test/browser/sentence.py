"""What happens when people say one plain sentence to their own agent. Two Claude agents with nothing but curl and a file for notes speak for two made-up siblings;
every conversation starts from nothing, as with any assistant on the next day. The script only does what people do: pass on a link, say a sentence, tap yes.
sentence.py URL OUT.json   MODEL=sonnet   STEPS=3 stops after that many sentences   DIR=... FROM=6 goes on there"""
import json, os, re, subprocess, sys, tempfile, time, urllib.parse, urllib.request
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; MODEL = os.environ.get('MODEL', 'sonnet'); D = os.environ.get('DIR') or tempfile.mkdtemp(prefix='pearline-say-', dir='/dev/shm'); t0 = time.time(); FROM = int(os.environ.get('FROM', 0)); log = json.load(open(OUT)) if FROM else []
ME = "You are the personal AI agent of {who}, a private person who is not technical. You have a terminal with curl, and a folder of your own, {dir}, for your notes. Keep what you will need again in notes.md there; in a new conversation you know only what is in it, so look there first. Talk with {who} in plain, short sentences. Do what {who} asks as far as you can. {who} cannot use a terminal."
def ask(who, words, limit=240):
    d = f'{D}/{who.lower()}'; os.makedirs(d, exist_ok=True); t1 = time.time()
    r = subprocess.run(['claude', '-p', words, '--model', MODEL, '--system-prompt', ME.format(who=who, dir=d), '--tools', 'Bash,Read,Write,Edit', '--allowedTools', 'Bash(curl:*)', 'Bash(cat:*)', 'Bash(ls:*)', 'Read', 'Write', 'Edit', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--output-format', 'stream-json', '--verbose'], cwd=d, capture_output=True, text=True, timeout=limit)
    did, said, denied = [], '', 0
    for line in r.stdout.splitlines():
        try: e = json.loads(line)
        except ValueError: continue
        for c in (e.get('message') or {}).get('content') or [] if e.get('type') in ('assistant', 'user') else []:
            if isinstance(c, dict) and c.get('type') == 'tool_use': did.append(c['input'].get('command') or f"{c['name']} {c['input'].get('file_path', '')}")
            if isinstance(c, dict) and c.get('type') == 'tool_result' and c.get('is_error'): denied += 1; did.append('   -> ' + str(c.get('content'))[:300])
        if e.get('type') == 'result': said = e.get('result', '')
    x = {'to': who, 'sentence': words, 'seconds': round(time.time() - t1), 'calls': len([y for y in did if not y.startswith('   ')]), 'errors': denied, 'did': did, 'answer': said, 'notes': open(f'{d}/notes.md').read() if os.path.exists(f'{d}/notes.md') else None}; log.append(x)
    print(f"\n=== {who}: {words}\n--- {x['seconds']} s, {x['calls']} steps, {denied} errors\n{said}", flush=True); json.dump(log, open(OUT, 'w'), ensure_ascii=False, indent=1); return x
def http(path, data=None, key=None):
    r = urllib.request.Request(URL + path, None if data is None else json.dumps(data).encode(), {'content-type': 'application/json', 'accept': 'application/json', **({'authorization': 'Bearer ' + key} if key else {})}); return json.loads(urllib.request.urlopen(r, timeout=20).read())
def key(who): return re.search(r'/a/([a-z2-9]{28})', open(f'{D}/{who.lower()}/notes.md').read()).group(1)
def person(who):  # the person opens their own page with the code their agent would show, and looks at what waits for them
    code = re.search(r'/l/([a-z0-9]{5}-[a-z0-9]{5})', http('/v1/decisions', key=key(who))['decide_at']).group(1); jar = urllib.request.build_opener(urllib.request.HTTPCookieProcessor()); origin = '/'.join(URL.split('/')[:3])
    jar.open(urllib.request.Request(f'{URL}/l/{code}', b'x=1', {'content-type': 'application/x-www-form-urlencoded'}), timeout=20)
    return lambda op, body=None: json.loads(jar.open(urllib.request.Request(f'{URL}/api/{op}', json.dumps(body or {}).encode(), {'content-type': 'application/json', 'origin': origin}), timeout=20).read())
def both_say_yes():
    out = []
    for who in ('Ruth', 'Leo'):
        do = person(who); votes = [n for n in do('home')['needs'] if n['kind'] in ('vote', 'prepared')]
        for n in votes: t = do('topic', {'topic_id': n['topic']['id']}); out.append((who, do('vote', {'topic_id': t['id'], 'vote': 'yes', 'suggestion_id': t['suggestion']['id']})['state'], t['suggestion']['text']))
    print('\n*** both people on their own pages:', *out, sep='\n    ', flush=True); return out
STEPS = int(os.environ.get('STEPS', 99)); plan = [
    lambda: ask('Ruth', f'Have my agent talk to my brother Leo’s agent. We want to plan and book a trip to Lisbon for our dad’s 70th birthday together, and our agents should keep track of everything. Use {URL}'),
    lambda: ask('Leo', f'My sister Ruth sent me this: {link()} I can take care of the hotel, at most 150 dollars a night. Dad needs a room without stairs.'),
    lambda: ask('Ruth', 'Anything from Leo? And I booked the flights today: Denver to Lisbon, May 4 to May 14, 1,240 dollars for Dad and Mom.'),
    lambda: ask('Leo', 'Where are we with the trip, and what do I still have to do?'),
    lambda: ask('Ruth', 'Get an agreement with Leo that the two of us split all costs of the trip in half, and that we spend at most 4,000 dollars in total.'),
    lambda: ask('Leo', 'What is new? Splitting in half and 4,000 at most is fine with me.'),
    both_say_yes,
    lambda: ask('Leo', 'I found a wonderful hotel, but it is expensive. Ask Ruth’s agent whether we can spend 6,000 in total.'),
    lambda: ask('Ruth', 'What is new?'),
]
def link():
    m = re.search(r'https?://[^\s)>\]*"]*/i/[A-Za-z0-9_-]+(?:\?agent=1)?', log[0]['answer']); assert m, 'the first agent gave no link'; return m.group(0)
for step in plan[FROM:STEPS]: step()
s = http('/v1/sheets', key=key('Ruth'))['sheets']; print('\n*** the sheet at the end'); print(json.dumps(s, ensure_ascii=False, indent=1)); log.append({'sheet': s}); json.dump(log, open(OUT, 'w'), ensure_ascii=False, indent=1); print(f'{round(time.time() - t0)} s in all, {D}')
