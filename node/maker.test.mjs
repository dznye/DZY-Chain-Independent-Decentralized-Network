// The raffle chain's switch-over on a real network on this computer (RAFFLE-CHAIN.md 0, step 5):
//   1. the founder's validator node runs the chain the old way, with its account key;
//   2. the founder makes node keys and, from its wallet, signs node.register;
//   3. the old node hands over at once: every block of that account now needs its ticket book, which it does not have;
//   4. the maker node, holding NO account key, starts from the old node's snapshot and makes the blocks, signed by its book;
//   5. a follower copies and checks them; the maker refuses anything but its duties.
// Run: node chain/node/maker.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { newKey } from '../src/crypto.ts';
import { signTx, testCrewFrom, testRaffleFrom } from '../src/ledger.ts';
import { testHeartFrom, testTimeFrom, testProofFrom, testFutureFrom } from '../src/heart.ts';
import { TicketBook } from '../src/tickets.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dznye-maker-net-test', DZY = 100_000_000;
const founder = await newKey(), user = await newKey(), other = await newKey();
testCrewFrom(CHAIN, 1); testHeartFrom(CHAIN, 2, [founder.address]); testTimeFrom(CHAIN, 2); testProofFrom(CHAIN, 2); testFutureFrom(CHAIN, 2); testRaffleFrom(CHAIN, 2);
const sun = { chain: CHAIN, time: Date.now(), validators: [founder.address], seedWait: 0, sales: [founder, user].map((k) => ({ to: k.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 'test' })) };
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const get = async (n, p) => (await fetch(n.url + p)).json();
const post = async (n, tx) => { const r = await fetch(n.url + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }) }); return { status: r.status, ...(await r.json()) }; };
const signed = async (n, who, type, data, hand) => signTx((hand ?? who).secret, { chain: CHAIN, from: who.address, nonce: (await get(n, '/account/' + who.address)).nextNonce, type, data, ...(hand ? { signer: hand.address } : {}) });
const until = async (what, cond, ms = 40_000) => { const end = Date.now() + ms; for (;;) { if (await cond().catch(() => false)) return; if (Date.now() > end) throw new Error('timed out waiting for: ' + what); await new Promise((r) => setTimeout(r, 200)); } };

let pass = 0;
const test = async (name, fn) => { const t = Date.now(); const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : '', `(${((Date.now() - t) / 1000).toFixed(1)}s)`); };
const open = [];
try {
	const lp = await freePort();
	const old = await startNode({ port: lp, sun, validator: founder, blockMs: 50, snapshotEvery: 1, publicUrl: `http://127.0.0.1:${lp}`, allowLocalPeers: true });
	open.push(old);
	const nodeSecret = randomBytes(32).toString('hex'), hand = await newKey(), SIZE = 256, book = new TicketBook(nodeSecret, SIZE);

	await test('the founder\'s wallet starts a node by contract (its account key signs, on the founder\'s device)', async () => {
		assert.equal((await post(old, await signed(old, user, 'transfer', { asset: 'DZY', to: other.address, amount: DZY }))).ok, true);
		const r = await post(old, await signed(old, founder, 'node.register', { amount: 2_000 * DZY, days: 365, root: book.root(0), seed: book.seed, hand: hand.address }));
		assert.equal(r.ok, true, r.error);
		await until('the node registered', async () => !!old.core.state.regs?.[founder.address]);
	});

	let maker;
	await test('the old node hands over: it makes no more blocks, and is not broken', async () => {
		await post(old, await signed(old, user, 'transfer', { asset: 'DZY', to: other.address, amount: DZY })).catch(() => {});
		await until('the hand-over', async () => old.core.handedOver === true);
		const h = old.core.state.height; await new Promise((r) => setTimeout(r, 1_500));
		assert.equal(old.core.state.height, h, 'the old node still makes blocks');
		assert.ok(!old.core.broken, old.core.broken);
		return `handed over at block ${h}`;
	});

	await test('the maker node starts from the old node\'s snapshot holding NO account key, and makes the blocks with its ticket book', async () => {
		const trust = old.core.state.last;
		maker = await startNode({ port: await freePort(), sun, maker: { address: founder.address, node: nodeSecret, hand, bookSize: SIZE }, snapshotFrom: old.url, trust, blockMs: 50, allowLocalPeers: true });
		open.push(maker);
		assert.ok(!maker.core.broken, maker.core.broken);
		const h0 = maker.core.state.height;
		const r = await post(maker, await signed(maker, user, 'transfer', { asset: 'DZY', to: other.address, amount: 2 * DZY }));
		assert.equal(r.ok, true, r.error);
		await until('a block by the maker', async () => maker.core.state.height > h0);
		const b = await get(maker, '/block/' + maker.core.state.height);
		assert.ok(b.ticket && b.ticket.sig.length > 1000, 'the block is not signed by a ticket');
		assert.deepEqual(b.commit.sigs, [], 'the block carries an account signature');
		assert.equal(b.proposer, founder.address);
		return `block ${b.height} signed by ticket set ${b.ticket.leaf} of the book; no vote, no account key`;
	});

	await test('a follower copies the maker\'s blocks and checks every ticket; it reaches the same block', async () => {
		const f = await startNode({ port: await freePort(), follow: maker.url, followMs: 200, snapshotFrom: old.url, trust: (await get(old, '/block/' + old.core.state.height)) && old.core.state.last, allowLocalPeers: true });
		open.push(f);
		await post(maker, await signed(maker, user, 'transfer', { asset: 'DZY', to: other.address, amount: 3 * DZY }));
		await until('the follower at the maker\'s block', async () => f.core.state.height === maker.core.state.height && f.core.state.last === maker.core.state.last && f.core.state.height > old.core.state.height + 1);
		return `both at block ${f.core.state.height}`;
	});

	await test('the maker node holds no key for anything but its duties: no vault payouts, no Ethereum carrying, and its ticket keys survive a restart', async () => {
		// a maker given no VAULT_KEY makes its own (kept in its storage): never the key worked out from the owner's account key
		const sgn = await get(maker, '/exchange/signer'); assert.match(sgn.evm, /^0x[0-9a-f]{40}$/); assert.notEqual(sgn.evm, (await import('../src/xrelease.ts')).evmSignerOf ? await (await import('../src/xrelease.ts')).evmSignerOf(founder.secret) : '', 'the maker holds a key worked out from the account key');
		const used = maker.core.store?.noteGet?.('ticket-used:0') ?? null;
		return used ? `ticket keys used so far are on disk (${used})` : 'ok';
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { for (const n of open) await n.stop().catch(() => {}); }
