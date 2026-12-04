// The swarm with real node programs on this computer (SWARM=1). An old-style validator runs a test chain; three nodes start
// knowing only their owners' addresses and one peer. They copy and check the chain from it, make their own keys and ask for
// licenses; the owners approve from the wallet; the nodes check in with their hand keys, the draw moves to them, and from then
// on they make the blocks together, keyless, with nobody in charge. Payments sent to any of them become final on all of them.
// Run: node chain/node/swarm.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { newKey } from '../src/crypto.ts';
import { signTx, testCrewFrom, testRaffleFrom } from '../src/ledger.ts';
import { testHeartFrom, testTimeFrom, testProofFrom, testFutureFrom } from '../src/heart.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dznye-swarm-net-test', DZY = 100_000_000;
const founder = await newKey(), owners = await Promise.all([0, 1, 2].map(() => newKey())), user = await newKey(), shop = await newKey();
testCrewFrom(CHAIN, 1); testHeartFrom(CHAIN, 2, [founder.address]); testTimeFrom(CHAIN, 2); testProofFrom(CHAIN, 2); testFutureFrom(CHAIN, 2); testRaffleFrom(CHAIN, 2);
const sun = { chain: CHAIN, time: Date.now(), validators: [founder.address], seedWait: 0, sales: [founder, user, ...owners].map((k) => ({ to: k.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 'test' })) };
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const get = async (url, p) => (await fetch(url + p)).json();
const post = async (url, tx) => { const r = await fetch(url + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }) }); return { status: r.status, ...(await r.json()) }; };
const signed = async (url, who, type, data) => signTx(who.secret, { chain: CHAIN, from: who.address, nonce: (await get(url, '/account/' + who.address)).nextNonce, type, data });
const until = async (what, cond, ms = 60_000) => { const end = Date.now() + ms; for (;;) { if (await cond().catch(() => false)) return; if (Date.now() > end) throw new Error('timed out waiting for: ' + what); await new Promise((r) => setTimeout(r, 250)); } };

let pass = 0;
const test = async (name, fn) => { const t = Date.now(); const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : '', `(${((Date.now() - t) / 1000).toFixed(1)}s)`); };
const open = [];
try {
	const op = await freePort(), oldUrl = `http://127.0.0.1:${op}`;
	const old = await startNode({ port: op, sun, validator: founder, blockMs: 50, publicUrl: oldUrl, allowLocalPeers: true }); open.push(old);
	assert.equal((await post(oldUrl, await signed(oldUrl, user, 'transfer', { asset: 'DZY', to: shop.address, amount: DZY }))).ok, true);
	const ports = await Promise.all(owners.map(() => freePort())), urls = ports.map((p) => `http://127.0.0.1:${p}`);
	const nodes = [];

	await test('three nodes start knowing only their owner\'s address and one peer; they copy and check the chain and ask for licenses', async () => {
		for (let i = 0; i < 3; i++) {
			const n = await startNode({ port: ports[i], sun, swarmMode: true, peers: [oldUrl, ...urls.filter((_, j) => j !== i)], maker: { address: owners[i].address, node: '', hand: { address: '', secret: '' } }, publicUrl: urls[i], blockMs: 50, watchMs: 500, allowLocalPeers: true });
			open.push(n); nodes.push(n); assert.ok(!n.core.broken, n.core.broken);
		}
		await until('the nodes copy the chain', async () => nodes.every((n) => n.core.state.height === old.core.state.height));
		for (const u of urls) { const l = await get(u, '/license'); assert.equal(l.licensed, false); assert.equal(l.ask.type, 'node.register'); }
	});

	await test('the owners approve from their wallets; the nodes check in by themselves; the draw moves to them', async () => {
		for (let i = 0; i < 3; i++) {
			const { fromStake: _f, ...ask } = (await get(urls[i], '/license')).ask.data;
			const r = await post(oldUrl, await signed(oldUrl, owners[i], 'node.register', { ...ask, amount: 2_000 * DZY, days: 365 }));
			assert.equal(r.ok, true, r.error);
		}
		await until('all three licensed', async () => (await Promise.all(urls.map((u) => get(u, '/license')))).every((l) => l.licensed));
		// (the crew is drawn once a period: those checked in by then; the others join at the next draw)
		await until('the draw moves to the licensed nodes', async () => { const v = nodes[0].core.state.validators; return v.length > 0 && v.every((x) => owners.some((o) => o.address === x)); }, 90_000);
		return `crew: ${nodes[0].core.state.validators.length} licensed nodes`;
	});

	await test('they make the blocks together, keyless: payments sent to any node become final on all three, in the same blocks', async () => {
		const sent = [];
		for (let i = 0; i < 6; i++) {
			const u = urls[i % 3], tx = await signed(u, user, 'transfer', { asset: 'DZY', to: shop.address, amount: (i + 1) * 1_000_000 });
			const r = await post(u, tx); assert.equal(r.ok, true, r.error); sent.push(tx.sig);
			await new Promise((ok) => setTimeout(ok, 1_500));
		}
		const finalHas = async (u) => { const t = await get(u, '/swarm/tip'), page = await get(u, `/blocks?from=1&limit=1000`); return { fin: t.final.height, sigs: new Set(page.blocks.flatMap((b) => b.txs.map((x) => x.sig))), blocks: page.blocks }; };
		await until('every payment final on every node', async () => { for (const u of urls) { const f = await finalHas(u); if (!sent.every((s) => f.sigs.has(s))) return false; } return true; }, 120_000);
		const all = await Promise.all(urls.map(finalHas)), k = Math.min(...all.map((a) => a.blocks.length));
		for (const a of all) assert.deepEqual(a.blocks.slice(0, k).map((b) => b.stateRoot), all[0].blocks.slice(0, k).map((b) => b.stateRoot), 'two nodes stored different final blocks');
		const tickets = all[0].blocks.filter((b) => b.ticket), makers = new Set(tickets.map((b) => b.proposer));
		assert.ok(tickets.length > 0 && tickets.every((b) => b.commit.sigs.length === 0));
		return `${k} final blocks agree; ${tickets.length} made by the swarm, by ${makers.size} different nodes`;
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { for (const n of open) await n.stop().catch(() => {}); }
