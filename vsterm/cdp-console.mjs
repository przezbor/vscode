// Attach to the workbench page, enable Runtime/Log, reload and print console output/exceptions.
const port = process.env.CDP_PORT || '9222';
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
function send(method, params = {}) {
	return new Promise(resolve => {
		const msgId = ++id;
		const listener = ev => {
			const msg = JSON.parse(ev.data);
			if (msg.id === msgId) {
				ws.removeEventListener('message', listener);
				resolve(msg);
			}
		};
		ws.addEventListener('message', listener);
		ws.send(JSON.stringify({ id: msgId, method, params }));
	});
}
ws.addEventListener('message', ev => {
	const msg = JSON.parse(ev.data);
	if (msg.method === 'Runtime.consoleAPICalled') {
		const text = msg.params.args.map(a => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' ');
		console.log(`[console.${msg.params.type}] ${text}`);
	} else if (msg.method === 'Runtime.exceptionThrown') {
		const d = msg.params.exceptionDetails;
		console.log(`[exception] ${d.text} ${d.exception?.description || d.exception?.value || ''} @ ${d.url || ''}:${d.lineNumber}:${d.columnNumber}`);
	} else if (msg.method === 'Log.entryAdded') {
		console.log(`[log.${msg.params.entry.level}] ${msg.params.entry.text} ${msg.params.entry.url || ''}`);
	} else if (msg.method === 'Network.loadingFailed') {
		console.log(`[network-failed] ${msg.params.errorText} ${msg.params.type} ${msg.params.requestId}`);
	}
});
await send('Runtime.enable');
await send('Log.enable');
await send('Network.enable');
await send('Page.enable');
await send('Page.reload', { ignoreCache: true });
const waitMs = Number(process.env.CDP_WAIT_MS || 8000);
await new Promise(r => setTimeout(r, waitMs));
ws.close();
