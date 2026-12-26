// Evaluate a JS expression in the workbench renderer via the Chrome DevTools Protocol.
// Usage: node vsterm/cdp.mjs "<expression>"  (or pipe the expression via stdin)
// The expression may use top-level await and `return` is implicit: it is wrapped in an async function.
import fs from 'node:fs';

const port = process.env.CDP_PORT || '9222';
let expression = process.argv[2];
if (!expression) {
	expression = fs.readFileSync(0, 'utf8');
}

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

function send(method, params) {
	return new Promise(resolve => {
		const msgId = ++id;
		pending.set(msgId, resolve);
		ws.send(JSON.stringify({ id: msgId, method, params }));
	});
}

const wrapped = `(async () => { ${expression} })()`;
const res = await send('Runtime.evaluate', { expression: wrapped, awaitPromise: true, returnByValue: true, userGesture: true });
if (res.result?.exceptionDetails) {
	console.error('Exception:', JSON.stringify(res.result.exceptionDetails, null, 2));
	ws.close();
	process.exit(1);
}
const value = res.result?.result?.value;
if (typeof value === 'string') {
	process.stdout.write(value);
} else {
	process.stdout.write(JSON.stringify(value, null, 2));
}
process.stdout.write('\n');
ws.close();
