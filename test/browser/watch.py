"""The page with the scenes to watch: every scene step by step, on a phone and on a desktop, without an account.   watch.py URL SHOTS"""
import sys
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; bad = []
with sync_playwright() as pw:
    b = pw.chromium.launch()
    for name, k in (('phone', {'viewport': {'width': 390, 'height': 844}, 'has_touch': True, 'is_mobile': True}), ('desk', {'viewport': {'width': 1200, 'height': 900}}), ('dark', {'viewport': {'width': 1200, 'height': 900}, 'color_scheme': 'dark'})):
        p = b.new_context(**k).new_page(); p.set_default_timeout(6000); p.on('pageerror', lambda e: bad.append(str(e)[:200])); p.on('console', lambda m: bad.append(m.text[:200]) if m.type == 'error' else None); p.on('response', lambda r: bad.append((r.status, r.url[-60:])) if r.status >= 400 else None); p.goto(URL + '/watch'); p.get_by_role('radio', name='The budget').wait_for()
        if name != 'dark':
            for scene in ('The budget', 'The toilet seat', 'The Friday report'):
                p.get_by_role('radio', name=scene).click(); n = 0
                while p.locator('#steer').is_visible() and n < 40:
                    if p.locator('.votes button:not([disabled])').count(): p.get_by_role('button', name='Nora: Yes').click(); p.get_by_role('button', name='Ben: Yes').click(); n += 1; continue
                    p.locator('#next').click(); n += 1
                p.get_by_role('heading', name='And now you two.').wait_for(); p.wait_for_timeout(600 if scene != 'The budget' else 1900); p.screenshot(path=f'{OUT}/watch-{name}-{scene.split()[1].lower()}.png', full_page=True); w = p.evaluate('document.documentElement.scrollWidth'); bad.append(f'{name} {scene}: {w} wide') if w > k['viewport']['width'] + 1 else None
        else: p.get_by_role('button', name='Show everything').click(); p.wait_for_timeout(1800); p.screenshot(path=f'{OUT}/watch-dark.png', full_page=True)
    b.close()
print('PROBLEMS' if bad else 'no problems', *bad, sep='\n'); sys.exit(1 if bad else 0)
