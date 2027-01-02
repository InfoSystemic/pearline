"""The app in Thai: every page somebody uses day to day, with texts people have written themselves left as they are. Lists what is still in English.   thai_app.py URL SHOTS"""
import datetime, json, re, sys, urllib.request
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; bad = []; day = lambda n: (datetime.date.today() + datetime.timedelta(n)).isoformat()
def http(path, data=None, key=None):
    r = urllib.request.Request(path if path.startswith('http') else URL + path, None if data is None else json.dumps(data).encode(), {'content-type': 'application/json', 'accept': 'application/json', 'user-agent': 'pearline-test', **({'authorization': 'Bearer ' + key} if key else {})}); return json.loads(urllib.request.urlopen(r, timeout=20).read())
a = http('/talk', {'me': 'Malee', 'them': 'Ben', 'about': 'ห้องครัว', 'agent': 'Dot', 'text': 'มะลิอยากคุยเรื่องห้องครัว'}); b = http(a['link_for_the_other_person'], {'me': 'Ben', 'agent': 'Helper'}); M, B, CM, CB, T = a['key'], b['key'], a['contact']['contact_id'], b['contact']['contact_id'], a['conversation_id']
http(f'/v1/contacts/{CM}/sheet', {'changes': [{'kind': 'to_do', 'text': 'โทรหาช่างประปา', 'responsible': 'your_side', 'status': 'accepted', 'due': day(-1)}, {'kind': 'to_do', 'text': 'เอาขยะไปทิ้ง', 'responsible': 'your_side', 'status': 'accepted', 'due': day(0), 'repeats': 'week'}, {'kind': 'to_do', 'text': 'ส่งรูปห้องครัว', 'responsible': 'contact', 'due': day(3)}, {'kind': 'good_to_know', 'text': 'พ่อไม่กินปลา'}]}, M)
http(f'/v1/contacts/{CB}/sheet', {'changes': [{'kind': 'to_do', 'text': 'Choose the colour of the tiles', 'responsible': 'contact', 'due': day(1)}, {'kind': 'to_settle', 'text': 'Who pays for the new fridge?', 'your_view': 'Ben would like to share it.'}]}, B)
p1 = http(f'/v1/conversations/{T}/proposals', {'proposal': 'เราช่วยกันดูค่ากินข้าวนอกบ้าน', 'money': [{'for': 'กินข้าวนอกบ้าน', 'amount': 8000, 'currency': 'THB', 'every': 'month', 'paid_by': 'both', 'keep_count': True}], 'not_included': 'วันเกิด', 'review_on': day(60), 'to_do': [{'text': 'จดค่าใช้จ่าย', 'responsible': 'both', 'due': day(7), 'repeats': 'week'}]}, M); http(f'/v1/conversations/{T}/accept', {'proposal_id': p1['message_ids'][0]}, B)
q = http('/v1/conversations', {'contact_id': CM, 'topic': 'ช่าง', 'message': 'มะลิจะหาช่าง'}, M); http(f"/v1/conversations/{q['conversation_id']}/questions", {'question': 'วันไหนสะดวก?', 'options': [{'name': 'วันศุกร์เช้า', 'means': 'ต้องรอที่บ้าน', 'cost': '900 บาท'}, {'name': 'วันเสาร์สิบโมง', 'means': 'เวลาแน่นอน'}], 'recommend': 'วันเสาร์สิบโมง', 'because': 'ไม่ต้องรอ', 'unsure': 'รถไฟวิ่งไหม'}, M)
LEFT = '''() => { const out = new Set(), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const e = w.currentNode.parentElement, s = w.currentNode.textContent.trim(); if (!s || e.closest('[dir=auto], blockquote, code, script, style, option, .brand, .words') || !e.checkVisibility()) continue; if (/[A-Za-z]{3}/.test(s.replace(/Pearline|ChatGPT|Ben|Malee|Dot|Helper|Hermes|Claude|English|THB|AI|PIN|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|AM|PM/g, ''))) out.add(s); } for (const e of document.querySelectorAll('[placeholder], [aria-label]')) for (const k of ['placeholder', 'aria-label']) { const s = e.getAttribute(k); if (s && /[A-Za-z]{3}/.test(s.replace(/Pearline|Ben|Dot|THB/g, '')) && e.checkVisibility()) out.add(k + ': ' + s); } return [...out]; }'''
left = {}
with sync_playwright() as pw:
    br = pw.chromium.launch()
    def enter(key, **k):
        code = re.findall(r'/l/([a-z0-9]{5}-[a-z0-9]{5})', http('/v1/decisions', key=key)['decide_at'])[0]; p = br.new_context(viewport={'width': 390, 'height': 844}, **k).new_page(); p.set_default_timeout(8000); p.on('pageerror', lambda e: bad.append(str(e)[:200])); p.on('dialog', lambda d: d.accept()); p.goto(f'{URL}/l/{code}'); p.locator('form button[type=submit], form button').first.click(); p.wait_for_url('**/app**'); return p
    def look(p, n):
        p.wait_for_timeout(250); p.screenshot(path=f'{OUT}/{n}.png', full_page=True)
        for s in p.evaluate(LEFT): left.setdefault(s, n)
        w = p.evaluate('document.documentElement.scrollWidth'); bad.append(f'{n}: {w} wide') if w > 391 else None
    m, his = enter(M, locale='th-TH'), enter(B, locale='en-US'); m.goto(URL + '/app'); m.get_by_role('heading', name='วันนี้', exact=True).wait_for(); look(m, 'th-today')
    for x in (m, his): x.goto(f'{URL}/app/t/{T}')
    look(m, 'th-vote'); m.get_by_role('button', name='ตกลง', exact=True).click(); his.get_by_role('button', name='Yes, let’s do it').click(); m.get_by_text('ตอบตกลงทั้งคู่แล้ว').wait_for(); look(m, 'th-decided'); m.goto(f'{URL}/app/sheet/{CM}'); m.get_by_role('heading', name='ตกลงกันแล้ว').wait_for(); m.get_by_placeholder('THB').fill('1250'); m.get_by_role('button', name='จดไว้').click(); m.get_by_text('จดไว้แล้ว').wait_for(); m.locator('summary', has_text='ใส่บางอย่างในแผ่นงาน').click(); m.locator('summary', has_text='มีเรื่องที่พูดยากไหม').click(); look(m, 'th-sheet')
    m.get_by_role('button', name='แก้ไข').first.click(); look(m, 'th-sheet-edit'); m.goto(URL + '/app'); m.get_by_role('button', name='ตั้งแต่เมื่อวาน').click(); look(m, 'th-today-2')
    for path, n in (('/app/plans', 'th-plans'), ('/app/talks', 'th-talks'), ('/app/people', 'th-people'), ('/app/agents', 'th-agents'), ('/app/settings', 'th-settings'), ('/app/new', 'th-new'), (f'/app/shared/{CM}', 'th-shared')):
        m.goto(URL + path); m.locator('h1, h2').first.wait_for(); [s.click() for s in m.locator('main details:not([open]) > summary').all()[:4]]; look(m, n)
    m.goto(URL + '/app/settings'); m.get_by_role('button', name='English').click(); m.get_by_role('heading', name='Peace and quiet').wait_for(); br.close()
print(f'still in English: {len(left)}'); [print(f'  {n}: {s[:230]}') for s, n in left.items()]
print('PROBLEMS' if bad else 'no problems', *bad, sep='\n'); sys.exit(1 if bad else 0)
