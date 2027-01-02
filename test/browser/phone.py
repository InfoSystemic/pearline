"""On a phone: one tap gives the sentence to the app in which somebody's agent lives, and one link leads from the desk to the steps for ChatGPT.   phone.py URL SHOTS"""
import re, sys
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; bad = []
SHARE = "window.given = []; Object.defineProperty(navigator, 'share', { value: async (x) => { window.given.push(x.text); } });"
with sync_playwright() as pw:
    b = pw.chromium.launch()
    def phone(share=True):
        c = b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
        if share: c.add_init_script(SHARE)
        p = c.new_page(); p.set_default_timeout(8000); p.on('pageerror', lambda e: bad.append(str(e))); p.on('response', lambda r: bad.append((r.status, r.url[-50:])) if r.status >= 400 and 'home' not in r.url else None); return p
    desk = b.new_context(java_script_enabled=False).new_page(); desk.goto(URL + '/talk'); desk.get_by_label('First name of the person you speak for').fill('Ruth'); desk.get_by_label('First name of the other person').fill('Leo'); desk.get_by_label('What it is about').fill('The picnic'); desk.get_by_label('Only to know').check(); desk.get_by_role('button', name='Start the talk').click()
    html = desk.content(); invite = re.findall(r'https?://[^<"\s]*/i/[A-Za-z0-9_-]+', html)[0]; home = re.findall(r'https?://[^<"\s]*/a/[A-Za-z0-9_-]+(?=<)', html)[0]
    leo = phone(); leo.goto(invite); leo.get_by_role('button', name='Give it to my agent').tap(); given = leo.evaluate('window.given'); assert len(given) == 1 and given[0].startswith('Talk to Ruth’s agent for me: ') and '?agent=1' in given[0], given; leo.screenshot(path=f'{OUT}/phone-invite.png', full_page=True)
    old = phone(False); old.goto(invite); assert not old.get_by_role('button', name='Give it to my agent').is_visible(); old.get_by_role('button', name='Copy').wait_for()
    start = phone(); start.goto(URL + '/'); start.get_by_role('button', name='Give it to my agent').first.tap(); said = start.evaluate('window.given'); assert len(said) == 1 and re.match(r'Talk to .+ agent about .+', said[0]), said; start.screenshot(path=f'{OUT}/phone-start.png')
    desk.goto(home); link = re.findall(r'https?://[^<"\s]*/l/[a-z0-9-]+\?t=connect', desk.content())[0]; ruth = phone(); ruth.goto(link); ruth.get_by_role('button', name='Open my page').tap(); ruth.wait_for_url('**/connect'); ruth.get_by_text('ChatGPT').first.wait_for(); ruth.screenshot(path=f'{OUT}/phone-connect.png', full_page=True)
    print('given to the agent:', given[0][:70], '|', said[0]); b.close()
print('PROBLEMS' if bad else 'no problems', *bad); sys.exit(1 if bad else 0)
