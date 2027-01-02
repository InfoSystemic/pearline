"""Only a phone: the page that connects ChatGPT offers the hourly look first, in both languages; the address in it works; and a contact gets the missing step.   look.py URL SHOTS"""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; bad = []
def http(path, data=None, key=None):
    r = urllib.request.Request(path if path.startswith('http') else URL + path, None if data is None else json.dumps(data).encode(), {'content-type': 'application/json', 'accept': 'application/json', 'user-agent': 'pearline-test', **({'authorization': 'Bearer ' + key} if key else {})}); return json.loads(urllib.request.urlopen(r, timeout=20).read())
text = lambda u: urllib.request.urlopen(urllib.request.Request(u, headers={'user-agent': 'ChatGPT-User/1.0'}), timeout=20).read().decode()
a = http('/talk', {'me': 'Malee', 'them': 'Ben', 'about': 'The hotel', 'agent': 'Dot', 'text': 'Hello'}); b = http(a['link_for_the_other_person'], {'me': 'Ben', 'agent': 'Helper'})
with sync_playwright() as pw:
    br = pw.chromium.launch()
    def enter(key, to, **k):
        code = re.findall(r'/l/([a-z0-9]{5}-[a-z0-9]{5})', http('/v1/decisions', key=key)['decide_at'])[0]; p = br.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, permissions=['clipboard-read', 'clipboard-write'], **k).new_page(); p.set_default_timeout(8000); p.on('pageerror', lambda e: bad.append(str(e)[:200])); p.goto(f'{URL}/l/{code}'); p.locator('form button').first.click(); p.wait_for_url('**/app**'); p.goto(URL + to); return p
    def wide(p, n): w = p.evaluate('document.documentElement.scrollWidth'); p.screenshot(path=f'{OUT}/{n}.png', full_page=True); return bad.append(f'{n}: {w} wide') if w > 391 else None
    m = enter(a['key'], '/connect', locale='th-TH'); m.get_by_role('heading', name='มีแค่มือถือ?').wait_for(); words = m.locator('section', has_text='มีแค่มือถือ?').locator('code').first.inner_text(); wide(m, '95-only-a-phone-th'); at = re.search(r'https?://\S+/n/[a-z0-9]+', words)[0]
    assert 'Nothing new' in words; assert 'Pearline, for Malee' in text(at), text(at)[:200]; assert text(at).count('Nothing new.') == 1
    http('/v1/conversations', {'contact_id': b['contact']['contact_id'], 'topic': 'โรงแรม', 'message': 'REQUEST: Please send the dates for the hotel'}, b['key']); t = text(at); assert 'NEW FROM BEN: 1 message' in t and 'REQUEST: “Please send the dates' in t, t; assert 'Nothing new.' in text(at)
    e = enter(b['key'], '/connect', locale='en-US'); e.get_by_role('heading', name='Only a phone? Then it looks once an hour').wait_for(); wide(e, '96-only-a-phone-en'); e.goto(URL + '/app/people'); e.locator('summary', has_text='Send Malee the missing step').click(); e.get_by_text('Look at my Pearline desk once an hour').wait_for(); e.get_by_role('button', name='ภาษาไทย').click(); e.get_by_text('ช่วยเข้าไปดูโต๊ะ Pearline').wait_for(); wide(e, '97-the-missing-step'); e.goto(URL + '/app/agents'); e.get_by_role('heading', name='Let it look by itself, once an hour').wait_for(); wide(e, '98-agents'); old = re.search(r'https?://\S+/n/[a-z0-9]+', e.locator('section', has_text='once an hour').locator('code').first.inner_text())[0]; e.get_by_role('button', name='Make a new address').click(); e.get_by_text('The old one shows nothing anymore.').wait_for()
    try: text(old); bad.append('the old address still works')
    except urllib.error.HTTPError as x: assert x.code == 404
    br.close()
print('PROBLEMS' if bad else 'no problems', *bad, sep='\n'); sys.exit(1 if bad else 0)
