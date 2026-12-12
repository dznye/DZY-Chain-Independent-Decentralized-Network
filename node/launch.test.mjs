// The dzy-mainnet launch, rehearsed on this computer with real node programs and the chain's own rules (hidden keys on):
//   1. the genesis validator (a plain key on the launch computer) makes the first blocks; the founder is a key line;
//   2. the founder pays four owners (key lines), and each owner licenses a node from its wallet (node.register);
//   3. the genesis validator hands over at the first licence (owner 1's node); the other three join and are licensed;
//   4. payments from hidden-key accounts become final on all four; one node stops, the other three keep going.
// Run: node chain/node/launch.test.mjs   (about 30-40 minutes: the nodes check in and wait for the draw in real time)
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { newKey, newLine } from '../src/crypto.ts';
import { lineTurn } from '../src/client.ts';
import { signHiddenTx, testAllocFrom } from '../src/ledger.ts';
import { testHeartFrom } from '../src/heart.ts';
import { TicketBook } from '../src/tickets.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dzy-mainnet', DZY = 100_000_000;
const V = await newKey(), F = await newLine(), U = await newLine(), OWNERS = await Promise.all([0, 1, 2, 3].map(() => newLine()));
testAllocFrom(CHAIN, 2, F.address); testHeartFrom(CHAIN, 2, OWNERS.map((o) => o.address)); // as written into ledger.ts and heart.ts at launch
const sun = { chain: CHAIN, time: Date.now(), validators: [V.address], seedWait: 0, sales: [{ to: F.address, units: 8_500 * DZY, paid: 1_000_000_000, proof: 'test: the founding purchase' }, { to: U.address, units: 100 * DZY, paid: 12_000_000, proof: 'test buyer' }] };
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const get = async (url, p) => (await fetch(url + p)).json();
const post = async (url, tx) => { const r = await fetch(url + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }) }); return { status: r.status, ...(await r.json()) }; };
const signed = async (url, who, type, data) => { const a = await get(url, '/account/' + who.address); return signHiddenTx(who.line, await lineTurn(who.line, a), { chain: CHAIN, from: who.address, nonce: a.nextNonce, type, data }); };
const until = async (what, cond, ms = 60_000) => { const end = Date.now() + ms; for (;;) { if (await cond().catch(() => false)) return; if (Date.now() > end) throw new Error('timed out waiting for: ' + what); await new Promise((r) => setTimeout(r, 500)); } };
const finalSigs = async (u) => new Set((await get(u, '/blocks?from=1&limit=100')).blocks.flatMap((b) => b.txs.map((x) => x.sig)));
const finalOn = async (urls, sig) => { for (const u of urls) { const tip = await get(u, '/swarm/tip'), from = Math.max(1, tip.final.height - 90); const b = await get(u, `/blocks?from=${from}&limit=100`); if (!b.blocks.some((x) => x.txs.some((t) => t.sig === sig))) return false; } return true; };

let pass = 0;
const test = async (name, fn) => { const t = Date.now(); const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : '', `(${((Date.now() - t) / 1000).toFixed(1)}s)`); };
const open = new Set();
const start = async (o) => { const n = await startNode(o); open.add(n); return n; };
const stop = async (n) => { await n.stop(); open.delete(n); };
try {
	const ports = await Promise.all([0, 1, 2, 3].map(() => freePort())), urls = ports.map((p) => `http://127.0.0.1:${p}`);
	const books = OWNERS.map(() => { const node = randomBytes(32).toString('hex'); return { node, book: new TicketBook(node, 256) }; }), hands = await Promise.all(OWNERS.map(() => newKey()));
	let launcher; const nodes = [];

	await test('genesis: the validator on the launch computer makes the first blocks; the founder holds 8,500 + the allocation', async () => {
		launcher = await start({ port: await freePort(), sun, validator: V, blockMs: 50, snapshotEvery: 1, allowLocalPeers: true });
		// a chain at rest sleeps (sun.ts SLEEP): a payment wakes it, and the allocation comes with block 2
		for (let i = 0; i < 2; i++) { const h = launcher.core.state.height; assert.equal((await post(launcher.url, await signed(launcher.url, U, 'transfer', { asset: 'DZY', to: V.address, amount: DZY }))).ok, true); await until('a block', async () => launcher.core.state.height > h); }
		await until('the allocation', async () => (await get(launcher.url, '/account/' + F.address)).balances.DZY === 480_000 * DZY);
		const f = await get(launcher.url, '/account/' + F.address);
		assert.equal(f.balances.DZY, 480_000 * DZY); assert.equal(f.hidden.fp, F.address, 'no key shown yet');
		return `founder ${f.balances.DZY / DZY} DZY`;
	});

	await test('the founder pays the four owners; owner 1 licenses its node from its wallet (hidden keys); the validator hands over', async () => {
		for (const o of OWNERS) { const r = await post(launcher.url, await signed(launcher.url, F, 'transfer', { asset: 'DZY', to: o.address, amount: 1_100 * DZY })); assert.equal(r.ok, true, r.error); await until('paid', async () => (await get(launcher.url, '/account/' + o.address)).balances.DZY > 0); }
		// once any licensed node is live, only licensed nodes make blocks: the launch computer stops at the first licence
		const r = await post(launcher.url, await signed(launcher.url, OWNERS[0], 'node.register', { amount: 1_000 * DZY, days: 365, root: books[0].book.root(0), seed: books[0].book.seed, hand: hands[0].address }));
		assert.equal(r.ok, true, r.error);
		await post(launcher.url, await signed(launcher.url, U, 'transfer', { asset: 'DZY', to: V.address, amount: DZY })).catch(() => {});
		await until('the hand-over', async () => launcher.core.handedOver === true, 120_000);
		return `the founder's main key used ${(await get(launcher.url, '/account/' + F.address)).hidden.used} times, each once`;
	});

	const maker = (i) => ({ address: OWNERS[i].address, node: books[i].node, hand: hands[i], bookSize: 256 });
	await test('the keyless node of owner 1 starts from the launch snapshot and makes the blocks; the launch computer stops', async () => {
		nodes[0] = await start({ port: ports[0], sun, swarmMode: true, peers: urls.slice(1), maker: maker(0), snapshotFrom: launcher.url, trust: launcher.core.state.last, publicUrl: urls[0], blockMs: 50, snapshotEvery: 1, watchMs: 500, allowLocalPeers: true });
		await stop(launcher);
		assert.equal((await get(urls[0], '/license')).licensed, true);
		const h0 = nodes[0].core.state.height;
		assert.equal((await post(urls[0], await signed(urls[0], U, 'transfer', { asset: 'DZY', to: F.address, amount: DZY }))).ok, true);
		await until('a block by the keyless node', async () => nodes[0].core.state.height > h0);
		return `block ${nodes[0].core.state.height}`;
	});

	await test('three more keyless nodes join from that snapshot; their owners license them from their wallets; all four in the draw', async () => {
		const trust = (await get(urls[0], '/')).snapshot.hash; // the snapshot that node offers (its latest final block, or where it started)
		for (let i = 1; i < 4; i++) nodes[i] = await start({ port: ports[i], sun, swarmMode: true, peers: urls.filter((_, j) => j !== i), maker: maker(i), snapshotFrom: urls[0], trust, publicUrl: urls[i], blockMs: 50, watchMs: 500, allowLocalPeers: true });
		for (let i = 1; i < 4; i++) {
			const r = await post(urls[0], await signed(urls[0], OWNERS[i], 'node.register', { amount: 1_000 * DZY, days: 365, root: books[i].book.root(0), seed: books[i].book.seed, hand: hands[i].address }));
			assert.equal(r.ok, true, r.error);
			await until('licensed ' + (i + 1), async () => (await get(urls[i], '/license')).licensed, 120_000);
		}
		await until('every node in the draw', async () => { const v = (await get(urls[0], '/validators')).validators; return OWNERS.every((o) => v.includes(o.address)); }, 3_600_000);
		return `validators: ${(await get(urls[0], '/validators')).validators.length}`;
	});

	await test('a payment from a hidden-key account becomes final on all four nodes', async () => {
		const tx = await signed(urls[1], U, 'transfer', { asset: 'DZY', to: F.address, amount: DZY });
		assert.equal((await post(urls[1], tx)).ok, true);
		const t0 = Date.now(); await until('final on all four', () => finalOn(urls, tx.sig), 180_000);
		return `final in ${((Date.now() - t0) / 1000).toFixed(0)} s`;
	});

	await test('one node stops: the other three keep making and finalizing blocks', async () => {
		await stop(nodes[0]); const rest = urls.slice(1);
		const tx = await signed(rest[0], U, 'transfer', { asset: 'DZY', to: F.address, amount: DZY });
		assert.equal((await post(rest[0], tx)).ok, true);
		const t0 = Date.now(); await until('final on the three', () => finalOn(rest, tx.sig), 300_000);
		return `final in ${((Date.now() - t0) / 1000).toFixed(0)} s without node 1`;
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { for (const n of open) await n.stop().catch(() => {}); }
