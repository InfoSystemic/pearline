"""The picture of a Collaboration Sheet for the website, with made-up people.   picture.py URL OUTDIR"""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]
def http(path, data=None, key=None):
    r = urllib.request.Request(path if path.startswith('http') else URL + path, None if data is None else json.dumps(data).encode(), {'content-type': 'application/json', 'accept': 'application/json', **({'authorization': 'Bearer ' + key} if key else {})}); return json.loads(urllib.request.urlopen(r, timeout=20).read())
ruth = http('/talk', {'me': 'Ruth', 'them': 'Leo', 'about': 'Dad’s 70th in Lisbon', 'agent': 'Dot', 'text': 'Ruth would like to plan a trip for Dad together.'}); leo = http(ruth['link_for_the_other_person'], {'me': 'Leo', 'agent': 'Hermes'}); R, L, C, T = ruth['key'], leo['key'], leo['contact']['contact_id'], ruth['conversation_id']
p1 = http(f'/v1/conversations/{T}/proposals', {'proposal': 'Ten days in Lisbon in May. We split the costs in half and spend at most 4,000 dollars in all.', 'to_do': [{'text': 'Book a hotel without stairs', 'responsible': 'contact', 'due': '2027-01-25'}, {'text': 'Get Dad’s passport renewed', 'responsible': 'your_side', 'due': '2027-02-15'}]}, R); http(f'/v1/conversations/{T}/accept', {'proposal_id': p1['message_ids'][0]}, L)
http(f'/v1/contacts/{C}/sheet', {'changes': [{'kind': 'good_to_know', 'text': 'Flights are booked: Denver to Lisbon, May 4 to 14, 1,240 dollars.'}]}, R)
with sync_playwright() as pw:
    b = pw.chromium.launch(); pages = []
    for key in (R, L):
        code = re.findall(r'/l/([a-z0-9]{5}-[a-z0-9]{5})', http('/v1/decisions', key=key)['decide_at'])[0]; p = b.new_context(viewport={'width': 390, 'height': 700}, device_scale_factor=2).new_page(); p.goto(f'{URL}/l/{code}'); p.get_by_role('button', name='Open my page').click(); p.goto(f'{URL}/app/t/{T}'); p.get_by_role('button', name='Yes, let’s do it').click(); p.wait_for_timeout(400); pages.append(p)
    p = pages[0]; p.goto(f'{URL}/app/sheet/{C}'); p.get_by_role('heading', name='Agreed').wait_for(); p.wait_for_timeout(500)
    p.evaluate("""() => { document.querySelector('header.bar')?.remove(); document.querySelector('.lead')?.remove(); document.querySelector('a.back')?.remove(); for (const x of document.querySelectorAll('.deal .row, button.link, .head button, #put')) x.remove(); const w = [...document.querySelectorAll('main > p')]; w.forEach((x) => x.remove()); document.querySelector('main').style.paddingTop = '18px'; }""")
    h = p.evaluate("Math.ceil(document.querySelector('main').lastElementChild.getBoundingClientRect().bottom + scrollY + 18)"); p.set_viewport_size({'width': 390, 'height': h}); p.screenshot(path=f'{OUT}/pearline-sheet.png'); print('picture', 390 * 2, h * 2); b.close()
