"""Say it once, and nobody gets a no. Jules' agent fills in the list, Jules confirms, and Maya's no stays with her agent. Usage: once.py URL SHOTS_DIR"""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright
URL, SHOTS = sys.argv[1].rstrip('/'), sys.argv[2]; problems = []
COPY = "Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied = t; } } });"
def say(link, name, **a):
    r = urllib.request.Request(link + '/do', json.dumps({'name': name, 'arguments': a}).encode(), {'content-type': 'application/json'}); return json.load(urllib.request.urlopen(r))['content'][0]['text']
with sync_playwright() as pw:
    b = pw.chromium.launch()
    def person(n, **o):
        c = b.new_context(**o); c.add_init_script(COPY); p = c.new_page(); p.set_default_timeout(8000); p.on('pageerror', lambda e: problems.append(f'{n}: {e}')); p.on('dialog', lambda d: d.accept()); return p
    def shot(p, n): p.wait_for_timeout(250); p.screenshot(path=f'{SHOTS}/o-{n}.png', full_page=True); w = p.evaluate('[document.documentElement.scrollWidth, innerWidth]'); problems.append(f'{n}: too wide {w}') if w[0] > w[1] else None
    maya = person('Maya', viewport={'width': 1200, 'height': 860}); jules = person('Jules', viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    maya.goto(URL + '/start'); maya.locator('#start [name=goal]').fill('A weekend trip in May'); maya.locator('#start [name=name]').fill('Maya'); maya.locator('#start [name=friend]').fill('Jules'); maya.locator('#start button[type=submit]').click(); link = maya.locator('code.long').inner_text()
    jules.goto(link + '?self=1'); jules.get_by_role('button', name='Join').click(); jules.get_by_role('heading', name='A weekend trip in May').wait_for(); topic = jules.url; tid = topic.rsplit('/', 1)[1]
    jules.goto(URL + '/app/agents'); jules.get_by_label('Something your agent may mention').fill('I get seasick'); jules.get_by_role('button', name='Add').first.click(); jules.get_by_text('I get seasick', exact=True).wait_for()
    jules.get_by_role('button', name='Let my agent fill this in').click(); jules.wait_for_timeout(400); task = jules.evaluate('window.__copied'); dot = b.new_context(java_script_enabled=False, viewport={'width': 1200, 'height': 900}).new_page(); dot.goto(re.search(r'http\S+/k/\S+', task).group(0)); dot.get_by_label('Agents may mention this').fill('I prefer trains to planes\nNot before 9 in the morning\nI like small towns'); dot.get_by_label('Keep secret').fill('I would love Lisbon'); shot(dot, 'agent-writes'); dot.get_by_role('button', name='Suggest these to Jules').click(); dot.get_by_text('Thank you.').wait_for()
    jules.get_by_role('heading', name='Your agent suggests').wait_for(); shot(jules, 'phone-suggestions')
    for t in ('I prefer trains', 'I like small towns', 'I would love Lisbon'): jules.locator('li', has_text=t).get_by_role('button', name='Save', exact=True).click(); jules.wait_for_timeout(250)
    jules.locator('li', has_text='Not before 9').get_by_role('button', name='No', exact=True).click(); jules.wait_for_timeout(300); assert jules.get_by_text('Not before 9').count() == 0; shot(jules, 'phone-saved')
    seats = {}
    for p in (maya, jules): p.goto(f'{URL}/app/t/{tid}'); p.get_by_role('button', name='Copy, and let it talk freely').click(); p.wait_for_timeout(500); seats[p] = re.search(r'http\S+/s/\S+', p.evaluate('window.__copied')).group(0)
    read = say(seats[jules], 'read_topic'); assert 'in every topic: I get seasick' in read and 'SECRET, in every topic: I would love Lisbon' in read
    say(seats[maya], 'read_topic'); say(seats[maya], 'reply', text='Maya would like the sea. What does Jules like?'); held = say(seats[jules], 'reply', text='How about Lisbon?'); assert 'Lisbon' in held and held.startswith('Held'), held
    say(seats[jules], 'reply', kind='proposal', text='A small town by the sea, reached by train: Sete, May 14 to 16?'); say(seats[maya], 'reply', kind='accept'); maya.get_by_role('button', name='Yes, let’s do it').wait_for(); shot(maya, 'result-first')
    maya.get_by_role('button', name='No', exact=True).click(); maya.get_by_label('What should change?').fill('Too far for a weekend'); shot(maya, 'soft-no'); maya.get_by_role('button', name='Keep looking').click(); maya.get_by_text('It is your agent’s move').wait_for(); shot(maya, 'after-no')
    jules.get_by_text('Not quite it yet. The agents keep looking.').wait_for(); assert 'Too far' not in jules.content(); shot(jules, 'phone-keep-looking'); assert 'Too far for a weekend' in say(seats[maya], 'read_topic')
    jules.get_by_text('Read along').click(); jules.get_by_text('What does Jules like?').wait_for(); b.close()
print('PROBLEMS:' if problems else 'no problems', *problems, sep='\n')
