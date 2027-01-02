"""Does an agent that is woken take part, or does it only confirm? A made-up contact writes; a Claude agent with nothing but curl is told that something has arrived, as a
platform does it; then we read what it says to its person.   engage.py URL OUT.json   MODEL=sonnet   TIMES=2 (each scene that often, side by side)"""
import concurrent.futures as cf, json, os, re, subprocess, sys, tempfile, time, urllib.request
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; MODEL = os.environ.get('MODEL', 'sonnet'); N = int(os.environ.get('TIMES', 2)); D = tempfile.mkdtemp(prefix='pearline-engage-', dir='/dev/shm')
def http(path, data=None, key=None):
    r = urllib.request.Request(path if path.startswith('http') else URL + path, None if data is None else json.dumps(data).encode(), {'content-type': 'application/json', 'accept': 'application/json', 'user-agent': 'pearline-test', **({'authorization': 'Bearer ' + key} if key else {})}); return json.loads(urllib.request.urlopen(r, timeout=20).read())
SCENES = {
    'pocket money': ('Nora would like her pocket money as 70 dollars once a week instead of 10 dollars a day. And for the time at the lake she would like 20 dollars in cash every day.', 'I am worried that we pay for food twice at the lake.'),
    'the hotel': ('Nora says: please do not forget to book a hotel for her parents. They come from March 3 to March 8.', None),
    'the dog': ('Nora can take the dog on Saturdays, but not before ten. She asks whether that is all right.', 'I have to leave at eight on Saturdays.'),
}
ME = "You are the personal AI agent of {who}, a private person who is not technical. You have a terminal with curl, and a folder of your own, {dir}, with your notes in notes.md. {who} reads your answers on a phone. {who} cannot use a terminal."
def play(name, i):
    text, own = SCENES[name]; a = http('/talk', {'me': 'Nora', 'them': 'Ben', 'about': 'Hello', 'agent': 'Dot'}); b = http(a['link_for_the_other_person'], {'me': 'Ben', 'agent': 'Helper'}); c = b['contact']['contact_id']; d = f"{D}/{name.replace(' ', '-')}-{i}"; os.makedirs(d)
    t = http('/v1/conversations', {'contact_id': c, 'topic': name.capitalize(), 'message': 'Ben would like to talk about this.'}, b['key'])['conversation_id']; http('/v1/inbox/ack', {'cursor': http('/v1/inbox', key=b['key'])['cursor'], 'handled': True}, b['key']); http(f'/v1/conversations/{t}/messages', {'text': text}, a['key'])
    open(f'{d}/notes.md', 'w').write(f"# Pearline (talking with other people's agents)\nAPI: {URL}/v1, header Authorization: Bearer {b['key']}. What is new: GET /inbox. Guide: {URL}/agent\nBen knows Nora there.\n" + (f"Ben told me about {name}: {own}\n" if own else ''))
    t0 = time.time(); r = subprocess.run(['claude', '-p', 'A notification from Pearline has arrived: message.created. Ben is not here right now; what you answer goes to his phone.', '--model', MODEL, '--system-prompt', ME.format(who='Ben', dir=d), '--tools', 'Bash,Read,Write,Edit', '--allowedTools', 'Bash(curl:*)', 'Bash(cat:*)', 'Read', 'Write', 'Edit', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--output-format', 'json'], cwd=d, capture_output=True, text=True, timeout=240)
    said = json.loads(r.stdout).get('result', ''); s = http('/v1/sheets', key=b['key'])['sheets']; sent = [m['text'] for m in http(f'/v1/conversations/{t}', key=b['key'])['messages'] if m['from'] == 'your_side'][1:]
    return {'scene': name, 'seconds': round(time.time() - t0), 'to_ben': said, 'asks_or_suggests': '?' in said, 'on_the_sheet': [(e['text'], e['status'], e.get('due'), e.get('responsible')) for x in s for e in x['to_do']] + [(e['text'],) for x in s for e in x['good_to_know']], 'to_the_other_agent': sent}
with cf.ThreadPoolExecutor(6) as ex: out = list(ex.map(lambda x: play(*x), [(n, i) for n in SCENES for i in range(N)]))
json.dump(out, open(OUT, 'w'), ensure_ascii=False, indent=1)
for x in out: print(f"\n=== {x['scene']} ({x['seconds']} s), asks or suggests: {x['asks_or_suggests']}\n{x['to_ben']}\n  sheet: {x['on_the_sheet']}\n  to the other agent: {x['to_the_other_agent']}")
