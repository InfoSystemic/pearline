"""The picture of a Collaboration Sheet for the website, with made-up people.   picture.py URL OUTDIR"""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]
def http(path, data=None, key=None):
    r = urllib.request.Request(path if path.startswith('http') else URL + path, None if data is None else json.dumps(data).encode(), {'content-type': 'application/json', 'accept': 'application/json', **({'authorization': 'Bearer ' + key} if key else {})}); return json.loads(urllib.request.urlopen(r, timeout=20).read())
ruth = http('/talk', {'me': 'Ruth', 'them': 'Leo', 'about': 'Dad’s 70th in Lisbon', 'agent': 'Dot', 'text': 'Ruth would like to plan a trip for Dad together.'}); leo = http(ruth['link_for_the_other_person'], {'me': 'Leo', 'agent': 'Hermes'}); R, L, C, T = ruth['key'], leo['key'], leo['contact']['contact_id'], ruth['conversation_id']
p1 = http(f'/v1/conversations/{T}/proposals', {'proposal': 'Ten days in Lisbon in May. We split the costs in half and spend at most 4,000 dollars in all.', 'to_do': [{'text': 'Book a hotel without stairs', 'responsible': 'contact', 'due': '2027-01-25'}]}, R); http(f'/v1/conversations/{T}/accept', {'proposal_id': p1['message_ids'][0]}, L)
q = http(f'/v1/contacts/{C}/sheet', {'changes': [{'kind': 'to_settle', 'text': 'Do we rent a car?', 'your_view': 'Trams are enough.'}]}, R)['entries'][0]['entry_id']; http(f'/v1/contacts/{C}/sheet', {'changes': [{'entry_id': q, 'your_view': 'One day out by the sea would be nice.'}]}, L); http('/v1/inbox/ack', {'cursor': http('/v1/inbox', key=L)['cursor'], 'handled': True}, L)
with sync_playwright() as pw:
    b = pw.chromium.launch(); pages = []
    for key in (R, L):
        code = re.findall(r'/l/([a-z0-9]{5}-[a-z0-9]{5})', http('/v1/decisions', key=key)['decide_at'])[0]; p = b.new_context(viewport={'width': 390, 'height': 700}, device_scale_factor=2).new_page(); p.goto(f'{URL}/l/{code}'); p.get_by_role('button', name='Open my page').click(); p.goto(f'{URL}/app/t/{T}'); p.get_by_role('button', name='Yes, let’s do it').click(); p.wait_for_timeout(400); pages.append(p)
    p = pages[0]; p.goto(f'{URL}/app/sheet/{C}'); p.get_by_role('heading', name='Settled', exact=True).wait_for(); p.wait_for_timeout(500)
    p.evaluate("""() => { document.querySelector('header.bar')?.remove(); document.querySelector('.lead')?.remove(); document.querySelector('a.back')?.remove(); for (const x of document.querySelectorAll('.deal .row, .question .row, button.link, .head button, #put, h3.whose')) x.remove(); const todo = [...document.querySelectorAll('h2')].find((x) => x.textContent === 'To do'); if (todo) { let n = todo; while (n) { const m = n.nextElementSibling; n.remove(); n = m; } } const w = [...document.querySelectorAll('main > p')]; w.forEach((x) => x.remove()); document.querySelector('main').style.paddingTop = '18px'; }""")
    h = p.evaluate("Math.ceil(document.querySelector('main').lastElementChild.getBoundingClientRect().bottom + scrollY + 18)"); p.set_viewport_size({'width': 390, 'height': h}); p.screenshot(path=f'{OUT}/pearline-sheet.png'); print('picture', 390 * 2, h * 2); b.close()
