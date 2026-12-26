// Clicks the center of the first element matching the CSS selector via CDP mouse events.
// Usage: node vsterm/click.mjs "<css selector>" [index]
const port = process.env.CDP_PORT || '9222';
const selector = process.argv[2];
const index = parseInt(process.argv[3] || '0', 10);

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('workbench'));
if (!page) { console.error('No workbench page target found'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
	ws.addEventListener('open', resolve, { once: true });
	ws.addEventListener('error', reject, { once: true });
});
let id = 0;
const pending = new Map();
ws.addEventListener('message', ev => {
	const msg = JSON.parse(ev.data);
	if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
function send(method, params = {}) {
	return new Promise(resolve => {
		const msgId = ++id;
		pending.set(msgId, resolve);
		ws.send(JSON.stringify({ id: msgId, method, params }));
	});
}

const res = await send('Runtime.evaluate', {
	expression: `(() => { const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`,
	returnByValue: true,
});
const pos = res.result?.result?.value;
if (!pos || !pos.w) {
	console.error('Element not found or not visible:', selector, JSON.stringify(res.result));
	ws.close();
	process.exit(1);
}

await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });
ws.close();
