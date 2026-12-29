"""Two agents wake up by themselves through the listener program. Usage: wake.py URL OUT.json AGENT_A AGENT_B"""
import json, os, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
URL, OUT, A, B = sys.argv[1].rstrip('/'), *sys.argv[2:5]; HERE = Path(__file__).parents[2]; t0 = time.time(); log = []
def note(s): s = f'{time.time() - t0:6.1f} s  {s}'; log.append(s); print(s, flush=True)
def api(cookie, op, body=None):
    r = urllib.request.urlopen(urllib.request.Request(f'{URL}/api/{op}', json.dumps(body or {}).encode(), {'content-type': 'application/json', 'origin': URL, **({'cookie': cookie} if cookie else {})}), timeout=30); return json.load(r), (r.headers.get('set-cookie') or '').split(';')[0]
# SCENE: trip (two friends), biz (a customer project), idea (two associates think a business idea through)
SCENES = {
    'trip': dict(a='Maya', b='Jules', think=False, goal='Find a weekend and a city for a short trip together. Suggest one plan.', wish='I like the sea. Any weekend in May except the first.', secret='I can spend 700 euros at most.', about_a='',
        about_b='I get seasick, so no boats', wish_b='Any weekend in May is fine.', secret_b='I would love Lisbon, but let Maya suggest it.'),
    'biz': dict(a='Nora', b='Sam', think=False, goal='Plan our customer project together: moving a wholesaler to a new ERP system. Who does what, when we start, when it is finished, and one fixed price for the customer. Suggest one plan.', wish='I do the data migration and the checks. I cannot start before March 8.', secret='I would do my part for 9,000 dollars if I had to.',
        about_a='No work on Fridays\nI only offer fixed prices, never hours', about_b='I do training and the first weeks after the start', wish_b='The customer wants to be live by June 1. Please keep the second week of April free for me.', secret_b='My father has surgery in the second week of April.'),
    'idea': dict(a='Sam', b='Nora', think=True, goal='Our business idea: a repair van for bikes that comes to offices, so people get their bike fixed while they work. Is it a good idea, and how should we start? Bring back one short plan.', wish='I love this idea and want to start this spring. I can repair bikes, and I like talking to people. The offices should pay, not the riders.', secret='I have already bought the van.',
        about_a='', about_b='I do the numbers before I do anything else', wish_b='I like the idea, but it is a lot at once. I want to see three paying offices before we spend real money.', secret_b='I am afraid Sam loses interest after two months, like last time. I can put in 8,000 dollars at most.')}
S = SCENES[os.environ.get('SCENE', 'trip')]; NA, NB = S['a'], S['b']
q, maya = api(None, 'quick', {'name': NA, 'friend': NB, 'goal': S['goal'], 'wishes': S['wish'], 'secret': S['secret'], 'think': S['think']}); tid = q['topic_id']
j, jules = api(None, 'invite-join', {'token': q['link'].split('/i/')[1], 'name': NB})
for c, k in ((maya, 'about_a'), (jules, 'about_b')):
    if S[k]: api(c, 'about-add', {'text': S[k]})
api(jules, 'note', {'topic_id': tid, 'text': S['wish_b']}); api(jules, 'note', {'topic_id': tid, 'secret': True, 'text': S['secret_b']})
for c in (maya, jules): api(c, 'free', {'topic_id': tid, 'free': True})
runs = []
for name, c, kind in ((NA, maya, A), (NB, jules, B)):
    code = api(c, 'setup-code')[0]['code']; home = tempfile.mkdtemp(prefix='pearline-conf-'); out = open(f'/tmp/pearline-listen-{name}.txt', 'w'); k, _, model = kind.partition(':')
    runs.append(subprocess.Popen(['node', str(HERE / 'listen/pearline-listen.mjs'), code, '--agent', k, *(['--model', model] if model else [])], env={**os.environ, 'PEARLINE_URL': URL, 'XDG_CONFIG_HOME': home} if k != 'hermes' else {**os.environ, 'PEARLINE_URL': URL, 'XDG_CONFIG_HOME': home}, stdout=out, stderr=subprocess.STDOUT)); note(f'{name} starts the listener with {kind}')
seen = set()
try:
    while time.time() - t0 < (400 if S['think'] else 110):
        for who, c in ((NA, maya), (NB, jules)):
            v = api(c, 'topic', {'topic_id': tid})[0]
            for x in v['messages']:
                if x['id'] not in seen: seen.add(x['id']); note(f"{x['who']}’s {x['agent'] or 'own words'} -> {x['kind']}: {x['text']}")
            if v['draft'] and v['draft']['id'] not in seen: seen.add(v['draft']['id']); note(f"STOPPED for {who}, {v['draft']['hits']}: {v['draft']['text']}"); api(c, 'reject', {'message_id': v['draft']['id'], 'why': 'Say it without that.'})
            if v['waiting_for_me'] and not v['draft']: note(f"{who} is asked: {v['lane'][-1]['text']}"); api(c, 'note', {'topic_id': tid, 'text': 'That is fine with me. Please suggest something concrete.'})
        if v['state'] != 'talking': note(f"RESULT {v['state']}: {(v['suggestion'] or {'text': v['messages'][-1]['text']})['text']}"); break
        time.sleep(1)
finally:
    for r in runs: r.terminate()
json.dump({'log': log, 'maya': api(maya, 'topic', {'topic_id': tid})[0], 'jules': api(jules, 'topic', {'topic_id': tid})[0]}, open(OUT, 'w'), indent=1, ensure_ascii=False)
