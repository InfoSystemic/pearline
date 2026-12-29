"""Two people use Pearline in real browsers: Maya on a laptop, Jules on a phone. Usage: walk.py URL SHOTS_DIR"""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright
URL, SHOTS = sys.argv[1].rstrip('/'), sys.argv[2]
problems = []
def post(path, body, key=None):
    r = urllib.request.Request(URL + path, json.dumps(body).encode(), {'content-type': 'application/json', **({'authorization': 'Bearer ' + key} if key else {})})
    return json.load(urllib.request.urlopen(r, timeout=70))
n = [0]
def person(browser, name, **opts):
    ctx = browser.new_context(**opts); ctx.add_init_script("localStorage.setItem('read', 'yes')"); page = ctx.new_page(); page.set_default_timeout(8000)
    cdp = ctx.new_cdp_session(page); cdp.send('WebAuthn.enable')
    cdp.send('WebAuthn.addVirtualAuthenticator', {'options': {'protocol': 'ctap2', 'transport': 'internal', 'hasResidentKey': True, 'hasUserVerification': True, 'isUserVerified': True, 'automaticPresenceSimulation': True}})
    page.on('console', lambda m: problems.append(f'{name}: {m.type}: {m.text}') if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: problems.append(f'{name}: page error: {e}'))
    page.on('dialog', lambda d: d.accept())
    return page
def shot(page, name):
    n[0] += 1; page.wait_for_timeout(250); page.screenshot(path=f'{SHOTS}/{n[0]:02d}-{name}.png', full_page=True)
    w = page.evaluate('[document.documentElement.scrollWidth, innerWidth]')
    if w[0] > w[1]: problems.append(f'{name}: wider than the screen, {w}')
def call(key, tool, **a):
    r = post('/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': tool, 'arguments': a}}, key)['result']
    return r['content'][0]['text']
def connect(page, app):
    page.goto(URL + '/app/agents'); page.get_by_role('radio', name=app).click(); page.get_by_role('button', name='Show me how').click()
    code = re.search(r'pearline-listen\.mjs ([A-Z0-9-]{14}) ', page.locator('.command code', has_text='pearline-listen').inner_text()).group(1)
    return post('/agent/claim', {'code': code, 'name': app})['key']
with sync_playwright() as p:
    b = p.chromium.launch()
    maya = person(b, 'Maya', viewport={'width': 1280, 'height': 860}); jules = person(b, 'Jules', viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    maya.goto(URL + '/app'); shot(maya, 'welcome')
    maya.get_by_label('Your name').fill('Maya'); maya.get_by_role('button', name='Create my account').click()
    maya.get_by_role('heading', name='Hello Maya').wait_for(); shot(maya, 'first-home')
    maya.goto(URL + '/app/people'); maya.get_by_label('Whom do you want to invite?').fill('Jules'); maya.get_by_role('button', name='Make a link').click()
    link = maya.locator('code.long').inner_text(); shot(maya, 'invite')
    jules.goto(link); jules.get_by_role('heading', name='Maya invites you').wait_for(); shot(jules, 'phone-invitation')
    jules.get_by_role('button', name='Join').click(); jules.locator('.words').wait_for(); shot(jules, 'phone-waiting')
    maya.goto(URL + '/app'); maya.get_by_text('accepted your invitation').wait_for(); assert maya.locator('.words').inner_text() == jules.locator('.words').inner_text(); shot(maya, 'confirm')
    maya.get_by_role('button', name='Yes, it is them').click(); maya.get_by_text('You are connected with Jules').wait_for()
    mk = connect(maya, 'Claude Code'); maya.get_by_role('button', name='Disconnect').wait_for(); shot(maya, 'agent')
    maya.goto(URL + '/app/new'); maya.get_by_label('What is it about?').fill('Dinner on Friday'); maya.get_by_label('What should the agents work out? Jules sees this.').fill('Find a restaurant and a time for Friday evening. Suggest one.')
    maya.get_by_label('What do you want?').fill('I would rather not drive.'); maya.get_by_label('What must it keep secret?').fill('My limit is $60.'); shot(maya, 'new-topic'); maya.get_by_role('button', name='Start', exact=True).click()
    maya.get_by_role('heading', name='Dinner on Friday').wait_for(); tid = maya.url.rsplit('/', 1)[1]; shot(maya, 'topic-start')
    print(call(mk, 'reply', topic_id=tid, text='Hi! Maya would like somewhere quiet on Friday, and she can spend up to $60. What does Jules like?'))
    maya.get_by_text('Careful:').wait_for(); shot(maya, 'held-with-warning')   # appears by itself, no reload
    maya.get_by_role('button', name='Not like this').click(); maya.get_by_label('Tell your agent why').fill('Do not mention the budget.'); maya.get_by_role('button', name='Send it back').click(); maya.get_by_text('You sent a draft back').wait_for()
    call(mk, 'reply', topic_id=tid, text='Hi! Maya would like somewhere quiet on Friday, close to the center. What does Jules like?')
    maya.locator('.draft blockquote').get_by_text('close to the center').wait_for(); maya.get_by_role('button', name='Send', exact=True).click(); maya.locator('.talk').get_by_text('close to the center').wait_for(); shot(maya, 'sent')
    jules.goto(URL + '/app'); jules.get_by_text('Maya answered. It is your move.').wait_for(); shot(jules, 'phone-home'); jules.get_by_role('link', name='Answer', exact=True).click()
    jules.get_by_role('button', name='Answer yourself').click(); jules.get_by_label('Your message').fill('Willow Café, Friday at 7:30? It is quiet and near the station.'); shot(jules, 'phone-answer'); jules.get_by_role('button', name='Send as a proposal').click()
    maya.locator('.proposal').wait_for(); call(mk, 'reply', topic_id=tid, kind='accept', text='That fits. Let us suggest it to both.')
    maya.get_by_text('wants to accept').wait_for(); maya.get_by_role('button', name='Send', exact=True).click(); maya.get_by_role('button', name='Yes, let’s do it').wait_for(); shot(maya, 'vote')
    maya.get_by_role('button', name='Yes, let’s do it').click(); maya.get_by_text('Now Jules decides').wait_for()
    jules.get_by_role('button', name='Yes, let’s do it').wait_for(); shot(jules, 'phone-vote'); jules.get_by_role('button', name='Yes, let’s do it').click(); jules.get_by_role('heading', name='Decided').wait_for(); shot(jules, 'phone-decided')
    maya.get_by_role('heading', name='Decided').wait_for(); shot(maya, 'decided'); maya.goto(URL + '/app'); maya.get_by_role('heading', name='Finished').wait_for(); shot(maya, 'home-later')
    maya.goto(URL + '/app/settings'); maya.get_by_role('heading', name='Ways in').wait_for(); shot(maya, 'settings'); jules.goto(URL + '/app/people'); jules.get_by_text('Answers in person').or_(jules.get_by_text('Has an agent connected')).wait_for(); shot(jules, 'phone-people')
    maya.get_by_role('button', name='Sign out', exact=True).click(); maya.get_by_role('button', name='I have an account').click(); maya.get_by_role('heading', name='Hello Maya').wait_for()
    for path, title in (('/i/nonsense', 'Not here anymore'), ('/d/nonsense', 'Not here anymore')): maya.goto(URL + path); maya.get_by_role('heading', name=title).wait_for()
    b.close()
real = [x for x in problems if '404' not in x]; print('PROBLEMS:' if real else 'no problems', *real, sep='\n')   # the two nonsense addresses answer 404, as they should
