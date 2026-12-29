"""Nora and Tom on phones, each with an agent that has only a browser (and no scripts). Usage: quick.py URL SHOTS_DIR"""
import re, sys, time
from playwright.sync_api import sync_playwright
URL, SHOTS = sys.argv[1].rstrip('/'), sys.argv[2]
problems, n = [], [0]
COPY = "Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } } });"
def phone(b, name, **o):
    c = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, **({} if __import__('os').environ.get('BROWSER') == 'firefox' else {'is_mobile': True}), **o); c.add_init_script(COPY); p = c.new_page(); p.set_default_timeout(8000)
    p.on('console', lambda m: problems.append(f'{name}: {m.text}') if m.type in ('error', 'warning') else None); p.on('pageerror', lambda e: problems.append(f'{name}: {e}')); p.on('dialog', lambda d: d.accept()); return p
def shot(p, name, full=True):
    n[0] += 1; p.wait_for_timeout(200); p.screenshot(path=f'{SHOTS}/q{n[0]:02d}-{name}.png', full_page=full)
    w = p.evaluate('[document.documentElement.scrollWidth, innerWidth]')
    if w[0] > w[1]: problems.append(f'{name}: wider than the screen {w}')
def dot(b, task):  # a cloud browser: opens the address from the pasted text, no scripts
    c = b.new_context(viewport={'width': 1280, 'height': 900}, java_script_enabled=False); p = c.new_page(); p.set_default_timeout(25000); p.goto(re.search(r'http\S+/s/\S+', task).group(0)); return p
def write(p, text, kind=None):
    if text: p.get_by_label('Message to').fill(text)
    if kind: p.get_by_label(kind).check()
    p.locator('#answer button').click()
with sync_playwright() as pw:
    b = getattr(pw, __import__('os').environ.get('BROWSER', 'chromium')).launch(); nora, tom = phone(b, 'Nora'), phone(b, 'Tom'); t0 = time.time(); took = lambda s: print(f'{time.time() - t0:5.1f} s  {s}')
    nora.goto(URL + '/'); shot(nora, 'start-page'); nora.goto(URL + '/start'); shot(nora, 'start-by-hand')
    nora.locator('#start [name=goal]').fill('Dinner on Friday, somewhere quiet'); nora.locator('#start [name=name]').fill('Nora'); nora.locator('#start [name=friend]').fill('Tom'); nora.locator('#start summary').click(); nora.get_by_label('What do you want?').fill('I like steak. Not before 7.'); nora.get_by_label('What must stay secret?').fill('My limit is $60.')
    nora.locator('#start button[type=submit]').click(); nora.get_by_role('heading', name='Send Tom this link').wait_for(); took('Nora has a topic'); shot(nora, 'after-start')
    link = nora.locator('code.long').inner_text(); nora.get_by_role('button', name='Copy, but ask me before each message').click(); nora.get_by_role('heading', name='Now paste it to my Dot').wait_for(); task = nora.evaluate('window.__copied')
    kd = dot(b, task); took('Nora\'s agent has opened its page'); shot(kd, 'agent-page')
    tom.goto(link + '?self=1'); tom.get_by_role('heading', name='Nora invites you').wait_for(); shot(tom, 'invitation'); tom.get_by_role('button', name='Join').click(); tom.get_by_role('heading', name='Dinner on Friday').wait_for(); took('Tom has joined')
    write(kd, 'Hi! Nora would like somewhere quiet on Friday. What does Tom like?'); kd.get_by_text('Handed to Nora').wait_for(); shot(kd, 'agent-waits')
    nora.get_by_role('button', name='Send, and let it talk freely').wait_for(); shot(nora, 'hold'); nora.get_by_role('button', name='Send, and let it talk freely').click()
    tom.get_by_text('What does Tom like?').wait_for(); took('TOM READS THE FIRST MESSAGE'); shot(tom, 'first-message')
    tom.get_by_label('What do you want?').fill('I love Italian food.'); tom.get_by_role('button', name='Copy, and let it talk freely').click(); tom.wait_for_timeout(600); md = dot(b, tom.evaluate('window.__copied')); write(md, 'Tom loves Italian. How about Willow Cafe at 7:30?', 'A proposal')
    kd.get_by_role('button', name='Wait for news').click(); kd.get_by_text('Accept the proposal above').wait_for(); took('NORA\'S AGENT HAS THE ANSWER'); shot(kd, 'agent-accept'); write(kd, '', 'Accept the proposal')
    for p in (nora, tom): p.get_by_role('button', name='Yes, let’s do it').wait_for()
    shot(nora, 'decide'); nora.get_by_role('button', name='Yes, let’s do it').click(); tom.get_by_role('button', name='Yes, let’s do it').click()
    for p in (nora, tom): p.get_by_role('heading', name='Decided').wait_for()
    took('BOTH SAID YES'); shot(tom, 'decided'); nora.goto(URL + '/app'); nora.get_by_role('heading', name='Hello Nora').wait_for(); (nora.get_by_text('Only this browser knows you').first.wait_for() if nora.evaluate('!!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create)') else None); shot(nora, 'topics')
    desk = b.new_page(viewport={'width': 1280, 'height': 900}); desk.on('pageerror', lambda e: problems.append(str(e))); desk.goto(URL + '/'); desk.wait_for_timeout(9500); desk.screenshot(path=f'{SHOTS}/q90-desk.png'); desk.screenshot(path=f'{SHOTS}/q91-desk-full.png', full_page=True)
    for path in ('/privacy', '/terms'): desk.goto(URL + path); desk.screenshot(path=f'{SHOTS}/q92{path.replace("/", "-")}.png', full_page=True)
    b.close()
print('PROBLEMS:' if problems else 'no problems', *problems, sep='\n')
