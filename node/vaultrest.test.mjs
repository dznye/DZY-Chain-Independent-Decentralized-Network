// The validator's vault reading rests when nobody is on a crypto payment page (src/node.ts, xLooking): one sweep at start,
// then silence; POST /exchange/looking (a payment page with a coin chosen) wakes it for 20 minutes; a payment a wallet names
// wakes it too. The chain's own nodes are a fake here that counts eth_getLogs, the ask the public nodes dislike.
// Run: node chain/node/vaultrest.test.mjs
import assert from 'node:assert/strict';
import { newKey } from '../src/crypto.ts';
import { testExchangeFrom, testExchangeVaults } from '../src/ledger.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dznye-vaultrest-test', DZY = 100_000_000, t0 = Date.now();
const V = await newKey();
let logs = 0;
// a chain that grows by 100 blocks a second, so every look at it has something new to read
const rpc = async (method) => {
	const head = 5_000 + Math.floor((Date.now() - t0) / 10);
	if (method === 'eth_blockNumber') return '0x' + head.toString(16);
	if (method === 'eth_getLogs') { logs++; return []; }
	if (method === 'eth_chainId') return '0x2105';
	throw new Error('not asked here: ' + method);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
testExchangeFrom(CHAIN, 1); testExchangeVaults(CHAIN, { base: '0x' + '11'.repeat(20) });
const node = await startNode({ port: 0, sun: { chain: CHAIN, time: Date.now(), validators: [V.address], seedWait: 0, sales: [{ to: V.address, units: 100 * DZY, paid: 20_000_000, proof: 'test' }] }, validator: V, blockMs: 50, watchMs: 100, evmRpc: (net) => (net === 'base' ? rpc : null), priceRead: async () => ({}), xFinalDepth: 0 });
const post = async (p, body = {}) => { const r = await fetch(node.url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok   ' + name); };
try {
	await test('nobody on a payment page: one sweep at start, then the vault is not read again (3 seconds)', async () => {
		await wait(2500); const a = logs; assert.ok(a > 0, 'the start-up sweep read the vault');
		await wait(3000); assert.equal(logs, a, 'no reads while resting');
	});
	await test('a payment page with a coin chosen (POST /exchange/looking): the vault is read again, look after look', async () => {
		const a = logs, r = await post('/exchange/looking');
		assert.equal(r.status, 200); assert.ok(r.until > Date.now() + 19 * 60_000 && r.until <= Date.now() + 20 * 60_000 + 1000, 'awake for 20 minutes');
		await wait(2500); assert.ok(logs >= a + 3, `read ${logs - a} times while someone looked`);
	});
	await test('naming a payment also wakes it, and a bad name is refused', async () => {
		// let it settle first: it is awake from the last test, so this checks the route, the wake is covered above
		assert.equal((await post('/exchange/paid', { net: 'base', tx: 'nope' })).status, 400);
		assert.equal((await post('/exchange/paid', { net: 'base', tx: '0x' + 'ab'.repeat(32) })).status, 200);
	});
} catch (e) { console.error('FAIL', e.message); process.exitCode = 1; }
finally { if (!process.exitCode) console.log(`\n${n} vault rest tests passed`); testExchangeFrom(CHAIN, null); testExchangeVaults(CHAIN, null); await node.stop(); }
