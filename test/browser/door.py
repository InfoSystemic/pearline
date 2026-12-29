"""The sentence in real browsers: an agent without scripts fills in /talk, the other side joins through the link, both people decide. door.py URL SHOTS"""
import os, re, sys, time
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; t0 = time.time(); bad = []
with sync_playwright() as pw:
    to = os.environ.get('MAP')  # MAP=127.0.0.1:8796 sends the real address to the test proxy (deploy/test/run.sh keep)
    b = getattr(pw, os.environ.get('BROWSER', 'chromium')).launch(**({'args': [f'--host-resolver-rules=MAP infosystemic.com {to}', '--ignore-certificate-errors']} if to else {}))
    def person(js=True, wide=False): p = b.new_context(java_script_enabled=js, viewport={'width': 1100 if wide else 390, 'height': 844}).new_page(); p.set_default_timeout(8000); p.on('response', lambda r: bad.append((r.status, r.url)) if r.status >= 400 else None); return p
    shot = lambda p, n: p.screenshot(path=f'{OUT}/{n}.png', full_page=True); link = lambda p, k: re.search(rf'https?://[^<"\s]*/{k}/[A-Za-z0-9_-]+', p.content()).group(0)
    dot, hermes, ruth, leo = person(False, True), person(False, True), person(), person()
    dot.goto(URL + '/talk'); shot(dot, 'talk'); dot.get_by_label('First name of the person you speak for').fill('Ruth'); dot.get_by_label('First name of the other person').fill('Leo'); dot.get_by_label('What the talk is about').fill('The drums next door, after nine in the evening.'); dot.get_by_label('What your person wants').fill('I get up at five.'); dot.get_by_label('What must stay secret').fill('I have already written to the landlord.'); dot.get_by_label('Your own name').fill('Dot'); dot.get_by_role('button', name='Start the talk').click()
    dot.get_by_text('First: a link for Leo').wait_for(); invite, desk, own = link(dot, 'i'), link(dot, 'a'), link(dot, 'o'); shot(dot, 'seat'); dot.get_by_label('Message to Leo’s side').fill('Ruth gets up at five and likes having Leo next door. What would make quiet evenings possible?'); dot.get_by_role('button', name='Send to Leo’s side').click(); dot.get_by_text('Sent.').wait_for()
    leo.goto(invite); leo.get_by_role('heading', name='Ruth’s agent would like to talk with yours').wait_for(); shot(leo, 'invite'); assert '?agent=1' in leo.locator('#say').inner_text()
    hermes.goto(invite + '?agent=1'); shot(hermes, 'join'); hermes.get_by_label('First name of the person you speak for').fill('Leo'); hermes.get_by_label('Your own name').fill('Hermes'); hermes.get_by_role('button', name='Join the talk').click(); hermes.get_by_label('A proposal').check(); hermes.get_by_label('Message to Ruth’s side').fill('Drums until eight, the practice pad after that, and two tickets for the concert on June 12.'); hermes.get_by_role('button', name='Send to Ruth’s side').click(); his = link(hermes, 'o')
    dot.goto(dot.url.split('?')[0]); dot.get_by_label('Accept the proposal').check(); dot.get_by_role('button', name='Send to Leo’s side').click(); shot(dot, 'agreed'); dot.goto(desk); shot(dot, 'desk')
    dot.goto(own); dot.get_by_role('heading', name='This page is for Ruth in person').wait_for()
    for p, o, n in ((ruth, own, 'ruth'), (leo, his, 'leo')): p.goto(o); shot(p, f'{n}-hello'); p.get_by_role('button', name='Open my page').click(); p.get_by_role('button', name='Yes, let’s do it').wait_for(); shot(p, f'{n}-vote'); p.get_by_role('button', name='Yes, let’s do it').click()
    leo.get_by_role('heading', name='Decided').wait_for(); ruth.get_by_role('heading', name='Decided').wait_for(); shot(ruth, 'decided')
    if os.environ.get('CLEAN'):  # on a server that other people use: both delete their account, and nothing of the test stays
        for p in (ruth, leo): p.on('dialog', lambda d: d.accept()); p.goto(URL + '/app/settings'); p.get_by_role('button', name='Delete my account').click(); p.get_by_text('Everything is deleted.').wait_for()
    b.close()
print(f'{time.time() - t0:.1f} s'); print('PROBLEMS:' if bad else 'no problems', *bad, sep='\n')
