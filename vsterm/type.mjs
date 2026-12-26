// Types text into the workbench page via CDP (real input events), optionally pressing Enter.
// Usage: node vsterm/type.mjs "text to type" [--enter] [--ctrl] [--shift] [--alt] [--key <key>]
const port = process.env.CDP_PORT || '9222';
const args = process.argv.slice(2);

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('workbench'));
if (!page) {
	console.error('No workbench page target found');
	process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
	ws.addEventListener('open', resolve, { once: true });
	ws.addEventListener('error', reject, { once: true });
});
let id = 0;
const pending = new Map();
ws.addEventListener('message', ev => {
	const msg = JSON.parse(ev.data);
	if (msg.id && pending.has(msg.id)) {
		pending.get(msg.id)(msg);
		pending.delete(msg.id);
	}
});
function send(method, params = {}) {
	return new Promise(resolve => {
		const msgId = ++id;
		pending.set(msgId, resolve);
		ws.send(JSON.stringify({ id: msgId, method, params }));
	});
}

let modifiers = 0;
let key = null;
let text = null;
let enter = false;
for (let i = 0; i < args.length; i++) {
	const a = args[i];
	if (a === '--enter') { enter = true; }
	else if (a === '--ctrl') { modifiers |= 2; }
	else if (a === '--shift') { modifiers |= 8; }
	else if (a === '--alt') { modifiers |= 1; }
	else if (a === '--key') { key = args[++i]; }
	else if (text === null) { text = a; }
}

if (text) {
	await send('Input.insertText', { text });
}
if (enter) {
	await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
}
if (key) {
	const keyCode = key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
	const code = key.length === 1 ? (/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /[0-9]/.test(key) ? `Digit${key}` : key) : key;
	const params = { key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
	await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
}
ws.close();
