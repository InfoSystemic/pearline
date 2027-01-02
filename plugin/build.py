#!/usr/bin/env python3
"""Checks the plugin against the limits OpenAI has published, and against the live server, and packs it.
build.py            checks and writes dist/pearline-VERSION.zip        build.py --offline   without asking the server
Sources: developers.openai.com/plugins/deploy/submission and .../submission-errors, read on January 2, 2027."""
import io, json, re, struct, sys, urllib.request, zipfile
from pathlib import Path
HERE = Path(__file__).resolve().parent; bad, todo = [], []
def need(ok, what):
    if not ok: bad.append(what)
m = json.loads((HERE / 'plugin.json').read_text('utf-8')); mcp = json.loads((HERE / 'mcp.json').read_text('utf-8')); x = m['extensions']['com.openai']; i = x['interface']; r = x['review']; p = x['publication']
CATEGORIES = ['Productivity', 'Creativity', 'Developer Tools', 'Business & Operations', 'Data & Analytics', 'Communication', 'Education & Research', 'Security', 'Finance', 'Healthcare', 'Travel', 'Entertainment', 'Other']
one = lambda s: isinstance(s, str) and s.strip() == s and s and '\n' not in s and not re.search(r'[\x00-\x1f\x7f]', s); https = lambda u, n: isinstance(u, str) and u.startswith('https://') and '@' not in u.split('/')[2] and len(u) <= n
need(m['$schema'] == 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json' and mcp['$schema'] == 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', 'schema'); need(re.fullmatch(r'[a-z0-9]+(-[a-z0-9]+)*', m['name']) and len(m['name']) <= 64, 'name'); need(re.fullmatch(r'\d+\.\d+\.\d+', m['version']), 'version'); need(0 < len(m['description']) <= 1024, 'description')
need(one(m['author']['name']) and len(m['author']['name']) <= 120 and len(m['author']['email']) <= 320 and https(m['author']['url'], 2048), 'author'); need(https(m['homepage'], 2048), 'homepage'); need(len(m['keywords']) <= 25, 'keywords')
need(one(i['displayName']) and len(i['displayName']) <= 30, 'displayName'); need(one(i['shortDescription']) and len(i['shortDescription']) <= 30, f"shortDescription, {len(i['shortDescription'])} characters"); need(0 < len(i['longDescription']) <= 4000 and not re.search(r'[\x00-\x09\x0b-\x1f]', i['longDescription']), 'longDescription'); need(one(i['developerName']) and len(i['developerName']) <= 80, 'developerName'); need(i['category'] in CATEGORIES, 'category')
need(len(i['capabilities']) <= 20 and all(one(c) and len(c) <= 120 for c in i['capabilities']), 'capabilities'); need(len(i['defaultPrompt']) <= 3 and len(set(i['defaultPrompt'])) == len(i['defaultPrompt']) and all(one(c) and len(c) <= 128 and '@' not in c for c in i['defaultPrompt']), 'defaultPrompt')
for k in ('websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL'): need(https(i[k], 1024), k)
need(not re.search(r'\b(free|price|pricing|discount|trial|subscription|best|better than|official|openai)\b', i['longDescription'] + i['shortDescription'] + m['description'], re.I), 'no prices, comparisons or claims about OpenAI in the listing')
def light(h): v = [int(h[k:k + 2], 16) / 255 for k in (1, 3, 5)]; v = [c / 12.92 if c <= .03928 else ((c + .055) / 1.055) ** 2.4 for c in v]; return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]
ratio = lambda a, b: (max(light(a), light(b)) + .05) / (min(light(a), light(b)) + .05); need(ratio(i['brandColor'], '#FFFFFF') >= 2, 'brandColor'); need(ratio(i['brandColorDark'], '#212121') >= 2, 'brandColorDark')
for k in ('logo', 'composerIcon'):
    f = HERE / i[k]; b = f.read_bytes(); w, h = struct.unpack('>II', b[16:24]); need(i[k].startswith('./') and b[:8] == b'\x89PNG\r\n\x1a\n' and w == h and 48 <= w <= 4096 and len(b) <= 5 << 20, f'{k} {w}x{h}')
names = []
for d in sorted((HERE / 'skills').iterdir()):
    t = (d / 'SKILL.md').read_text('utf-8'); head = re.match(r'---\n(.*?)\n---\n(.+)', t, re.S); need(head, f'{d.name}: front matter'); f = dict(l.split(': ', 1) for l in head[1].split('\n')); names.append(f['name'])
    need(f['name'] == d.name and len(f"{m['name']}:{f['name']}") <= 64, f'{d.name}: name'); need(0 < len(f['description']) <= 1024 and ': ' not in f['description'], f'{d.name}: description'); need(head[2].strip(), f'{d.name}: empty')
need(len(set(names)) == len(names), 'skill names'); need((HERE / x['onboardingSkill']).is_file(), 'onboardingSkill')
pos, neg = r['test_cases']['positive'], r['test_cases']['negative']; need(len(pos) == 5 and len(neg) == 3, '5 positive and 3 negative cases'); need(all(c.get(k) for c in pos for k in ('description', 'prompt', 'tools_triggered', 'expected_behavior')) and all(c.get(k) for c in neg for k in ('description', 'prompt')), 'test cases'); need('test_credentials' not in r and 'reviewer_instructions' not in r, 'no credentials in the package'); need(p['release_notes'], 'release notes'); need(not {'apps', 'hooks'} & set(x), 'no app references or hooks')
server = mcp['mcpServers']; need(list(server) == ['pearline'], 'exactly one server'); s = server['pearline']; a = s['extensions']['com.openai']['auth']; need(s['type'] == 'streamable-http' and https(s['url'], 1024) and 'headers' not in s, 'server'); need(a['type'] == 'oauth' and a['client'] == {'mode': 'dcr'} and all(https(a[k], 1024) for k in ('authorizationUrl', 'tokenUrl', 'registrationUrl')), 'sign-in')
if not r.get('demo_recording_url'): todo.append('demo_recording_url: a video of the plugin at work inside ChatGPT. It can be added here or in the dashboard.')
files = [f for f in sorted(HERE.rglob('*')) if f.is_file() and f.relative_to(HERE).parts[0] in ('plugin.json', 'mcp.json', 'skills', 'assets')]
private = re.compile(rb'pl[ark]_[A-Za-z0-9_-]{20}|/[aosik]/[a-z2-9]{20}|whsec_|password\s*[:=]\s*\S|/ho[m]e/|@g[m]ail', re.I); [need(not private.search(f.read_bytes()), f'{f.name}: something private') for f in files if f.suffix != '.png']
if '--offline' not in sys.argv:
    get = lambda u, **k: urllib.request.urlopen(urllib.request.Request(u, headers={'user-agent': 'pearline-plugin-check'}, **k), timeout=20)
    for k in ('websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL'): need(get(i[k]).status == 200, f'{k} does not answer')
    res = json.load(get(s['url'].replace('/mcp', '/.well-known/oauth-protected-resource/mcp'))); meta = json.load(get('https://infosystemic.com/.well-known/oauth-authorization-server/pearline')); need(res['resource'] == a['resource'] == s['url'] and res['authorization_servers'] == [a['authorizationServerBase']] and set(a['defaultScopes']) <= set(res['scopes_supported']), 'the server announces something else (resource)'); need([meta['authorization_endpoint'], meta['token_endpoint'], meta['registration_endpoint']] == [a['authorizationUrl'], a['tokenUrl'], a['registrationUrl']], 'the server announces something else (sign-in)')
    tools = {v['operationId'] for q in json.load(get('https://infosystemic.com/pearline/v1/openapi.json'))['paths'].values() for v in q.values()}; text = ' '.join(c['tools_triggered'] + ' ' + c['expected_behavior'] for c in pos) + ' '.join((d / 'SKILL.md').read_text('utf-8') for d in (HERE / 'skills').iterdir()); used = set(re.findall(r'\b(?:get|list|prepare|accept|revoke|mute|start|deliver|read|acknowledge|send|create|update|resolve|request|record)_[a-z_]+', text)); need(used <= tools, f'tools that do not exist: {sorted(used - tools)}'); print(f'{len(used)} of {len(tools)} tools are named in skills and test cases; all of them exist')
if bad: print('NOT READY:', *bad, sep='\n  '); sys.exit(1)
out = HERE / 'dist' / f"pearline-{m['version']}.zip"; out.parent.mkdir(exist_ok=True); buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
    for f in files: e = zipfile.ZipInfo(f.relative_to(HERE).as_posix(), (2027, 1, 2, 0, 0, 0)); e.compress_type = zipfile.ZIP_DEFLATED; e.external_attr = 0o644 << 16; z.writestr(e, f.read_bytes())
out.write_bytes(buf.getvalue()); print(f'{out}  {len(buf.getvalue())} bytes, {len(files)} files'); print(*[f'still open: {t}' for t in todo], sep='\n')
