"""The guide at /connect, step by step: a person with an agent in a browser connects ChatGPT. A program plays ChatGPT: it registers itself, asks for the Allow,
subscribes, takes the event, reads and confirms. The guide has to tick off each step by itself.
connect.py URL SHOTS     the server needs HOOKS_PRIVATE=1, because the events go to this computer"""
import base64, hashlib, json, re, secrets, sys, threading, time, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1].rstrip('/'), sys.argv[2]; CB = 'https://chatgpt.com/connector_platform_oauth_redirect'; t0 = time.time(); got = []; bad = []
class Hook(BaseHTTPRequestHandler):
    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers['content-length']))); self.send_response(200); self.send_header('content-type', 'application/json'); self.end_headers(); self.wfile.write(json.dumps({'challenge': b['challenge']} if b.get('type') == 'verification' else {}).encode()); got.append(b)
    def log_message(self, *a): pass
hook = HTTPServer(('127.0.0.1', 0), Hook); threading.Thread(target=hook.serve_forever, daemon=True).start()
def http(u, data=None, head=None, form=False):
    r = urllib.request.Request(u, None if data is None else (urllib.parse.urlencode(data) if form else json.dumps(data)).encode(), {**({} if data is None else {'content-type': 'application/x-www-form-urlencoded' if form else 'application/json'}), **(head or {})}); x = urllib.request.urlopen(r, timeout=20); return json.loads(x.read() or b'{}')
say = lambda s: print(f'{time.time() - t0:5.1f} s  {s}', flush=True)
with sync_playwright() as pw:
    b = pw.chromium.launch(); dot = b.new_context(java_script_enabled=False).new_page(); dot.goto(URL + '/talk')
    for k, v in (('First name of the person you speak for', 'Ruth'), ('First name of the other person', 'Leo'), ('What it is about', 'The garden')): dot.get_by_label(k).fill(v)
    dot.get_by_role('button', name='Start the talk').click(); dot.get_by_text('A link for Leo').wait_for(); desk = re.findall(r'https?://[^<"\s]*/a/[a-z2-9]+(?=<)', dot.content())[0]; dot.goto(desk); assert '/connect' in dot.inner_text('main'); code = dot.locator('b.words').last.inner_text()
    c = b.new_context(viewport={'width': 390, 'height': 844}); guide = c.new_page(); guide.set_default_timeout(9000); guide.on('pageerror', lambda e: bad.append(str(e)[:200])); guide.on('dialog', lambda d: d.accept('PrometheDot' if d.type == 'prompt' else None)); shot = lambda n: guide.screenshot(path=f'{OUT}/{n}.png', full_page=True); card = lambda n: guide.locator('section.card').filter(has=guide.get_by_role('heading', name=re.compile(rf'^{n}\.')))
    guide.goto(URL + '/connect'); card(1).get_by_text('Now', exact=True).wait_for(); shot('40-connect-who'); guide.get_by_label('Sign-in code').fill(code); guide.get_by_role('button', name='That is me').click(); card(2).get_by_text('Now', exact=True).wait_for(); assert 'You are Ruth' in card(1).inner_text(); shot('41-connect-add'); say('signed in with the code of the agent')
    p = urllib.parse.urlparse(URL); srv = http(f'{p.scheme}://{p.netloc}/.well-known/oauth-authorization-server{p.path}'); reg = http(srv['registration_endpoint'], {'client_name': 'ChatGPT', 'redirect_uris': [CB]}); v = secrets.token_urlsafe(48); q = {'response_type': 'code', 'client_id': reg['client_id'], 'redirect_uri': CB, 'state': 's', 'code_challenge': base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b'=').decode(), 'code_challenge_method': 'S256', 'resource': URL + '/mcp'}
    gpt = c.new_page(); gpt.set_default_timeout(9000); gpt.route('https://chatgpt.com/**', lambda r: r.fulfill(status=200, body='back at the app')); gpt.goto(srv['authorization_endpoint'] + '?' + urllib.parse.urlencode(q)); gpt.get_by_role('button', name='Allow').click(); gpt.wait_for_url('https://chatgpt.com/**'); tok = http(srv['token_endpoint'], {'grant_type': 'authorization_code', 'code': urllib.parse.parse_qs(urllib.parse.urlparse(gpt.url).query)['code'][0], 'client_id': reg['client_id'], 'redirect_uri': CB, 'code_verifier': v}, form=True); gpt.close()
    H = {'authorization': 'Bearer ' + tok['access_token']}; rpc = lambda m, a: http(URL + '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': m, 'params': a}, H)['result']
    guide.bring_to_front(); card(3).get_by_text('Now', exact=True).wait_for(); assert 'ChatGPT is connected' in card(2).inner_text(); shot('42-connect-watch'); say('the guide has noticed the Allow by itself')
    rpc('events/subscribe', {'name': 'message.created', 'arguments': {}, 'delivery': {'mode': 'webhook', 'url': f'http://127.0.0.1:{hook.server_port}/hook', 'secret': 'whsec_' + base64.b64encode(secrets.token_bytes(32)).decode()}}); guide.get_by_role('button', name='Send a test message').wait_for(); assert 'told as soon as something arrives' in card(3).inner_text(); say('and the subscription')
    guide.get_by_role('button', name='Send a test message').click(); t1 = time.time()
    while not [e for e in got if e.get('name') == 'message.created']: assert time.time() - t1 < 8; time.sleep(.1)
    guide.get_by_text('Your agent’s platform or program was told').locator('..').get_by_text('in the same second').wait_for(); shot('43-connect-told'); m = [e for e in got if e.get('name') == 'message.created'][0]['data']['message_id']; rpc('tools/call', {'name': 'read_message', 'arguments': {'message_id': m}}); rpc('tools/call', {'name': 'acknowledge_messages', 'arguments': {'message_ids': [m], 'handled': True}}); guide.get_by_role('heading', name='That was it').wait_for(); assert 'It does. Told in the same second' in card(4).inner_text() and 'Pearline test' not in guide.inner_text('main'), guide.inner_text('main'); shot('44-connect-done'); say('told, fetched, confirmed: every step is ticked')
    guide.goto(URL + '/app/agents'); guide.get_by_role('button', name='Rename').last.click(); guide.get_by_text('PrometheDot').first.wait_for(); guide.get_by_role('link', name='Step by step').wait_for(); shot('45-agents'); say('renamed'); b.close()
print('no problems' if not bad else bad); sys.exit(1 if bad else 0)
