// A self-keying node (RAFFLE-CHAIN.md, the swarm): it is given only its owner's account address. It makes its own keys, keeps
// them in its own storage, follows and checks the chain, and shows a license request. The owner approves it from the wallet
// (node.register). The node sees the license on the chain and starts making blocks by itself: nobody handles a node key,
// nothing is restarted, no setting is changed. Run: node chain/node/selfkey.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { newKey } from '../src/crypto.ts';
import { signTx, testCrewFrom, testRaffleFrom } from '../src/ledger.ts';
import { testHeartFrom, testTimeFrom, testProofFrom, testFutureFrom } from '../src/heart.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dznye-selfkey-test', DZY = 100_000_000;
const owner = await newKey(), user = await newKey(), other = await newKey();
testCrewFrom(CHAIN, 1); testHeartFrom(CHAIN, 2, [owner.address]); testTimeFrom(CHAIN, 2); testProofFrom(CHAIN, 2); testFutureFrom(CHAIN, 2); testRaffleFrom(CHAIN, 2);
const sun = { chain: CHAIN, time: Date.now(), validators: [owner.address], seedWait: 0, sales: [owner, user].map((k) => ({ to: k.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 'test' })) };
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const get = async (n, p) => (await fetch(n.url + p)).json();
const post = async (n, tx) => { const r = await fetch(n.url + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }) }); return { status: r.status, ...(await r.json()) }; };
const signed = async (n, who, type, data) => signTx(who.secret, { chain: CHAIN, from: who.address, nonce: (await get(n, '/account/' + who.address)).nextNonce, type, data });
const until = async (what, cond, ms = 40_000) => { const end = Date.now() + ms; for (;;) { if (await cond().catch(() => false)) return; if (Date.now() > end) throw new Error('timed out waiting for: ' + what); await new Promise((r) => setTimeout(r, 200)); } };

let pass = 0;
const test = async (name, fn) => { const t = Date.now(); const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : '', `(${((Date.now() - t) / 1000).toFixed(1)}s)`); };
const open = [];
try {
	const old = await startNode({ port: await freePort(), sun, validator: owner, blockMs: 50, allowLocalPeers: true }); open.push(old);
	assert.equal((await post(old, await signed(old, user, 'transfer', { asset: 'DZY', to: other.address, amount: DZY }))).ok, true);
	await until('block 2', async () => old.core.state.height >= 2);
	let node, ask;

	await test('a node given only its owner\'s address makes its own keys, follows the chain and asks for a license', async () => {
		node = await startNode({ port: await freePort(), sun, maker: { address: owner.address, node: '', hand: { address: '', secret: '' } }, follow: old.url, followMs: 200, blockMs: 50, allowLocalPeers: true });
		open.push(node);
		assert.ok(!node.core.broken, node.core.broken);
		const lic = await get(node, '/license');
		assert.equal(lic.account, owner.address); assert.equal(lic.licensed, false); assert.equal(lic.ask.type, 'node.register');
		ask = lic.ask.data;
		assert.match(ask.root, /^[0-9a-f]{64}$/); assert.match(ask.seed, /^[0-9a-f]{64}$/); assert.match(ask.hand, /^[0-9a-f]{64}$/);
		const text = JSON.stringify(lic);
		assert.ok(!/secret/i.test(text), 'the license request shows a secret');
		await until('the node follows', async () => node.core.state.height === old.core.state.height);
		return `asks for node.register (root ${ask.root.slice(0, 8)}…, hand ${ask.hand.slice(0, 8)}…)`;
	});

	await test('the owner approves it from the wallet; the old node hands over; the new node sees its license and makes blocks by itself', async () => {
		const { fromStake: _f, ...data } = ask; // the owner chooses the stake and the term
		const r = await post(old, await signed(old, owner, 'node.register', { ...data, amount: 1_000 * DZY, days: 365 }));
		assert.equal(r.ok, true, r.error);
		await until('the license on the chain', async () => !!node.core.state.regs?.[owner.address]);
		await until('the node becomes a maker', async () => node.core.leads === true);
		const h0 = node.core.state.height;
		assert.equal((await post(node, await signed(node, user, 'transfer', { asset: 'DZY', to: other.address, amount: 2 * DZY }))).ok, true);
		await until('a block by the self-keyed node', async () => node.core.state.height > h0);
		const b = await get(node, '/block/' + node.core.state.height);
		assert.ok(b.ticket && b.ticket.sig.length > 1000, 'the block is not ticket-signed'); assert.deepEqual(b.commit.sigs, []);
		const lic = await get(node, '/license'); assert.equal(lic.licensed, true);
		return `block ${b.height} by a node whose keys nobody ever saw`;
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { for (const n of open) await n.stop().catch(() => {}); }
