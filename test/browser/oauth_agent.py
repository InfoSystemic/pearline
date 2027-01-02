"""A real agent program signs in through the Allow page. Usage: oauth.py URL codex|hermes"""
import os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
URL, KIND = sys.argv[1].rstrip('/'), sys.argv[2]; home = tempfile.mkdtemp(prefix='pearline-oauth-'); env = {**os.environ, 'CODEX_HOME': home, 'HERMES_HOME': home, 'BROWSER': 'true', 'DISPLAY': ''}
cmd = {'codex': ['codex', 'mcp', 'add', 'pearline', '--url', f'{URL}/mcp'], 'hermes': ['hermes', 'mcp', 'add', 'pearline', '--url', f'{URL}/mcp', '--auth', 'oauth']}[KIND]
with sync_playwright() as pw:
    b = pw.chromium.launch(); p = b.new_page(); p.set_default_timeout(9000); p.goto(URL + '/start'); p.get_by_label('What is it about?').fill('Test'); p.get_by_label('Your name').fill('Maya'); p.get_by_label('Their name').fill('Jules'); p.get_by_role('button', name='Start', exact=True).click(); p.get_by_role('heading', name='Send Jules this link').wait_for()
    log = open(f'{home}/log', 'w+'); run = subprocess.Popen(cmd, env=env, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.PIPE, text=True); link = None
    for _ in range(120):
        m = re.search(r'https?://\S+/oauth/authorize\?\S+', open(f'{home}/log').read().replace('\n', '')) or re.search(r'https?://\S+/oauth/authorize\?\S+', open(f'{home}/log').read())
        if m: link = m.group(0); break
        time.sleep(.25)
    if not link: print('no sign-in address. The program said:', open(f'{home}/log').read()[-900:]); run.kill(); sys.exit(1)
    p.goto(link); p.get_by_role('button', name='Allow').wait_for(); print(p.locator('h1').inner_text(), '|', p.locator('.fine').inner_text()[:90]); p.get_by_role('button', name='Allow').click(); p.wait_for_timeout(1500); print('back at:', p.url.split('?')[0])
    try: run.communicate(input='y\n', timeout=25)
    except subprocess.TimeoutExpired: run.kill()
    p.goto(URL + '/app/agents'); p.wait_for_timeout(600); print('Pearline shows:', p.locator('.list').first.inner_text().replace('\n', ' | ')); print('program:', re.sub(r'\s+', ' ', open(f'{home}/log').read())[-330:]); b.close()
