"""A browser as an MCP server on standard input/output, about as much as a cloud browser gives an agent: open an
address, read the page, fill a box, choose an option, press a button. For testing Pearline with real AI agents."""
import json, sys
from playwright.sync_api import sync_playwright
T = lambda _n, d, **p: {'name': _n, 'description': d, 'inputSchema': {'type': 'object', 'properties': {k: {'type': 'string', 'description': v} for k, v in p.items()}, 'required': list(p)}}
TOOLS = [T('open_page', 'Opens a web address and shows what is on the page.', url='The address'), T('read_page', 'Shows what is on the open page now.'), T('fill', 'Writes text into a box.', label='The label of the box', text='The text'), T('choose', 'Chooses an option (radio button or checkbox).', label='The label of the option'), T('press', 'Presses a button or link and shows the page that follows.', name='The text on the button')]
p = None
def start():  # the browser starts with the first tool call, so the agent finds the tools at once
    global p
    if p is None: p = sync_playwright().start().chromium.launch().new_page(); p.set_default_timeout(25000)
if True:
    def look():
        p.wait_for_timeout(150)
        ctl = p.evaluate("""() => [...document.querySelectorAll('textarea,input:not([type=hidden]),button,summary')].filter((e) => e.offsetParent).map((e) => e.tagName === 'BUTTON' || e.tagName === 'SUMMARY' ? `[button] ${e.innerText}` : `[${e.type === 'radio' ? (e.checked ? 'chosen option' : 'option') : 'box'}] ${e.labels?.[0]?.innerText.trim()}`)""")
        return f'{p.title()}\n{p.url}\n\n{p.inner_text("body")}\n\nCONTROLS\n' + '\n'.join(ctl)
    def run(n, a):
        start()
        if n == 'open_page': p.goto(a['url'])
        elif n == 'fill': p.get_by_label(a['label'][:40]).first.fill(a['text']); return 'Filled.'
        elif n == 'choose': p.get_by_label(a['label'][:40]).first.check(); return 'Chosen.'
        elif n == 'press': p.locator('button:visible, summary:visible, a:visible').filter(has_text=a['name'][:60]).first.click(); p.wait_for_load_state()
        return look()
    for line in sys.stdin:
        m = json.loads(line); r = None
        if 'id' not in m: continue
        if m['method'] == 'initialize': r = {'protocolVersion': m['params']['protocolVersion'], 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'browser', 'version': '1'}}
        elif m['method'] == 'tools/list': r = {'tools': TOOLS}
        elif m['method'] == 'tools/call':
            try: r = {'content': [{'type': 'text', 'text': run(m['params']['name'], m['params'].get('arguments', {}))}]}
            except Exception as e: r = {'isError': True, 'content': [{'type': 'text', 'text': str(e).split('\n')[0]}]}
        print(json.dumps({'jsonrpc': '2.0', 'id': m['id'], **({'result': r} if r is not None else {'error': {'code': -32601, 'message': 'Method not found'}})}), flush=True)
