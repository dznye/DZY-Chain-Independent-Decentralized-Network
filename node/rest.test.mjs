// A home node at rest (node/server.mjs, `rest`): nobody reading it → it asks the live node far less often; someone reading
// it → it copies at once. Run: node chain/node/rest.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { newKey } from '../src/crypto.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dznye-rest-test', v = await newKey();
const lead = await startNode({ port: 0, validator: v, blockMs: 200, sun: { chain: CHAIN, time: Date.now(), validators: [v.address], seedWait: 0, sales: [] } });
// a counting door in front of the live node: every request the home node makes to it is counted
let asks = 0;
const door = createServer(async (req, res) => {
	asks++;
	const r = await fetch(lead.url + req.url, { method: req.method, headers: { 'content-type': 'application/json' }, body: req.method === 'POST' ? await new Promise((ok) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => ok(b)); }) : undefined });
	res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
});
await new Promise((ok) => door.listen(0, '127.0.0.1', ok));
const doorUrl = `http://127.0.0.1:${door.address().port}`, wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(1500);
const home = await startNode({ port: 0, follow: doorUrl, followMs: 10_000, rest: { after: 0, every: 60_000 } });
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok   ' + name); };
try {
	await test('nobody reading it: one copy, then it rests (no second round within 12 seconds, where followMs is 10)', async () => {
		await wait(3000); const first = asks; assert.ok(first > 0, 'it copied once at start');
		await wait(9000); assert.equal(asks, first, 'no round while resting');
	});
	await test('someone reads it: it copies at once, without waiting out the rest', async () => {
		const before = asks, h = home.core.state.height;
		await fetch(home.url + '/');
		await wait(2000);
		assert.ok(asks > before, 'it asked the live node again');
		assert.ok(home.core.state.height > h, 'and holds newer blocks');
	});
	await home.stop();
	await test('without rest, a home node keeps its usual pace', async () => {
		const other = await startNode({ port: 0, follow: doorUrl, followMs: 10_000 });
		try { await wait(3000); const first = asks; await wait(9000); assert.ok(asks > first, 'a second round came'); }
		finally { await other.stop(); }
	});
	console.log(`\n${n} rest tests passed`);
} finally { await home.stop(); await lead.stop(); door.close(); }
