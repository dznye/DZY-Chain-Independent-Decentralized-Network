// One validator, several machines (ledger.ts spares): an account names standby machines for its node; when the active
// machine goes silent, a spare's own hand key moves the node to it, with no owner's PIN. Written as attacks.
// Run: node spares.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import { sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, '\n    ', e.message); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 4 }, () => newKey())), [V, A, B] = K; let chains = 0;
const key64 = () => randomBytes(32).toString('hex'), book = () => ({ root: key64(), seed: key64() });
const MIN = 60_000;
const fresh = async ({ spares = true } = {}) => {
	const n = 'dznye-spares-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2); if (spares) L.testSparesFrom(n, 2);
	const s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.slice(0, 3).map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0); return s;
};
const send = async (s, k, type, data = {}, time = s.time) => L.applyTx(s, await L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data }), time, V.address);
/** a transaction for account `acct`, signed by a hand key */
const byHand = async (s, acct, hand, type, data = {}, time = s.time) => L.applyTx(s, await L.signTx(hand.secret, { chain: s.chain, from: acct.address, signer: hand.address, nonce: L.nonceOf(s, acct.address) + 1, type, data }), time, V.address);
const refused = async (fn, why) => assert.rejects(fn, why);
const unchanged = async (s, fn, why) => { const before = JSON.stringify(s); await refused(fn, why); assert.equal(JSON.stringify(s), before, 'a refused transaction changed something'); };
const whole = (s) => assert.equal(L.holdings(s).DZY, 12e6 * DZY, 'DZY made or lost');
/** A runs a node with hand key h0; its active machine last checked in at `at` */
const withNode = async (s, at = s.time) => {
	const h0 = await newKey();
	await send(s, A, 'node.register', { amount: dzy(1_000), days: 365, ...book(), hand: h0.address });
	(s.nodes ??= {})[A.address] = { ...(s.nodes[A.address] ?? {}), at };
	return h0;
};

await test('Off until its block: no spare can be named, no takeover, on a chain without it (dzy-mainnet from block 260)', async () => {
	const s = await fresh({ spares: false }); await withNode(s); const h = await newKey();
	await unchanged(s, () => send(s, A, 'node.spare', { ...book(), hand: h.address }), /spares are not on/);
	await unchanged(s, () => byHand(s, A, h, 'node.takeover'), /cannot sign|spares are not on/);
	assert.equal(L.sparesFrom('dzy-mainnet'), 260, 'the live chain start block is not the one set');
	for (const c of ['dznye-mainnet', 'some-other-chain']) assert.equal(L.sparesFrom(c), Infinity, `${c} has spares on`);
});

await test('The owner names spares: each its own book and hand key, at most four; no book or hand key twice, anywhere', async () => {
	const s = await fresh(); const h0 = await withNode(s);
	const b1 = book(), h1 = await newKey();
	await send(s, A, 'node.spare', { ...b1, hand: h1.address });
	assert.deepEqual(L.regOf(s, A.address).spares, [{ ...b1, hand: h1.address }]);
	await unchanged(s, async () => send(s, A, 'node.spare', { ...b1, hand: (await newKey()).address }), /already named/);
	await unchanged(s, () => send(s, A, 'node.spare', { ...book(), hand: h1.address }), /already named/);
	await unchanged(s, () => send(s, A, 'node.spare', { ...book(), hand: h0.address }), /already named/);
	await unchanged(s, () => send(s, A, 'node.spare', book()), /hand/);
	await unchanged(s, async () => send(s, A, 'node.spare', { ...book(), hand: (await newKey()).address, vault: '0x' + '1'.repeat(40) }), /not expected/);
	// another account cannot use a spare's book for its own node
	await unchanged(s, () => send(s, B, 'node.register', { amount: dzy(1_000), days: 365, ...b1 }), /already named/);
	for (let i = 0; i < 3; i++) await send(s, A, 'node.spare', { ...book(), hand: (await newKey()).address });
	await unchanged(s, async () => send(s, A, 'node.spare', { ...book(), hand: (await newKey()).address }), /at most 4/);
	await unchanged(s, async () => send(s, B, 'node.spare', { ...book(), hand: (await newKey()).address }), /runs no node/);
	whole(s);
});

await test('A spare takes over only after 30 silent minutes, signed by its own hand key; the old machine is retired for good', async () => {
	const s = await fresh(); const h0 = await withNode(s), r = L.regOf(s, A.address), old = { root: r.root, seed: r.seed };
	const b1 = book(), h1 = await newKey();
	await send(s, A, 'node.spare', { ...b1, hand: h1.address });
	const lastSeen = s.nodes[A.address].at, feeBefore = L.balanceOf(s, A.address, 'DZY');
	await unchanged(s, () => byHand(s, A, h1, 'node.takeover', {}, lastSeen + 29 * MIN), /checked in 29 minutes ago/);
	// nobody but a spare: not the active hand, not another key, not the owner's own key
	await unchanged(s, () => byHand(s, A, h0, 'node.takeover', {}, lastSeen + 31 * MIN), /hand key only checks in|cannot sign|only one of this node/);
	await unchanged(s, async () => byHand(s, A, await newKey(), 'node.takeover', {}, lastSeen + 31 * MIN), /cannot sign/);
	await unchanged(s, () => send(s, A, 'node.takeover', {}, lastSeen + 31 * MIN), /only one of this node/);
	await unchanged(s, () => byHand(s, A, h1, 'node.takeover', { root: key64() }, lastSeen + 31 * MIN), /names nothing/);
	await byHand(s, A, h1, 'node.takeover', {}, lastSeen + 31 * MIN);
	const now = L.regOf(s, A.address);
	assert.equal(now.root, b1.root); assert.equal(now.seed, b1.seed); assert.equal(now.hand, h1.address); assert.equal(now.n, 0);
	assert.equal(now.spares, undefined, 'the spare that took over is still listed as a spare');
	assert.equal(now.amt, dzy(1_000), 'the stake changed'); assert.equal(now.end, r.end, 'the term changed');
	for (const k of [old.root, old.seed, h0.address]) assert.ok(s.usedRegKeys.includes(k), 'an old key is not retired');
	assert.equal(L.balanceOf(s, A.address, 'DZY'), feeBefore, 'a takeover cost the account DZY');
	// the old machine is out: its hand key is no longer the node's (it can neither check in nor take back)
	await refused(() => byHand(s, A, h0, 'node.checkin', { seen: [s.height, s.last] }, lastSeen + 32 * MIN), /cannot sign/);
	whole(s);
});

await test('Right after a takeover the new machine has its 30 minutes: a second spare cannot snatch it at once', async () => {
	const s = await fresh(); await withNode(s);
	const h1 = await newKey(), h2 = await newKey();
	await send(s, A, 'node.spare', { ...book(), hand: h1.address }); await send(s, A, 'node.spare', { ...book(), hand: h2.address });
	const t = s.nodes[A.address].at + 40 * MIN;
	await byHand(s, A, h1, 'node.takeover', {}, t);
	await unchanged(s, () => byHand(s, A, h2, 'node.takeover', {}, t + 5 * MIN), /checked in 5 minutes ago/);
	await byHand(s, A, h2, 'node.takeover', {}, t + 31 * MIN); // the first spare went silent too
	assert.equal(L.regOf(s, A.address).hand, h2.address);
});

await test('A node that never checked in: its first spare starts the clock, so no spare takes over at once', async () => {
	const s = await fresh(); await withNode(s); delete s.nodes[A.address];
	const h1 = await newKey(), t = s.time;
	await send(s, A, 'node.spare', { ...book(), hand: h1.address }, t);
	await unchanged(s, () => byHand(s, A, h1, 'node.takeover', {}, t + 10 * MIN), /10 minutes ago/);
	await byHand(s, A, h1, 'node.takeover', {}, t + 31 * MIN);
});

await test('A stopped node: a spare brings it back without waiting', async () => {
	const s = await fresh(); await withNode(s); const h1 = await newKey();
	await send(s, A, 'node.spare', { ...book(), hand: h1.address });
	await send(s, A, 'node.stop', {});
	await byHand(s, A, h1, 'node.takeover', {}, s.nodes[A.address].at + MIN);
	assert.equal(L.regOf(s, A.address).stop, undefined); assert.ok(L.regLive(s, A.address));
});

await test('Dropping a spare retires its keys; a spare hand key can do nothing else (no transfer, no check-in)', async () => {
	const s = await fresh(); await withNode(s); const b1 = book(), h1 = await newKey();
	await send(s, A, 'node.spare', { ...b1, hand: h1.address });
	await unchanged(s, () => byHand(s, A, h1, 'transfer', { to: B.address, asset: 'DZY', amount: 1 }), /cannot sign/);
	await unchanged(s, () => byHand(s, A, h1, 'node.checkin', { seen: [s.height, s.last] }), /cannot sign/);
	await unchanged(s, async () => send(s, A, 'node.spare', { drop: (await newKey()).address }), /no spare/);
	await unchanged(s, () => send(s, A, 'node.spare', { drop: h1.address, root: key64() }), /only the hand key/);
	await send(s, A, 'node.spare', { drop: h1.address });
	assert.equal(L.regOf(s, A.address).spares, undefined);
	for (const k of [b1.root, b1.seed, h1.address]) assert.ok(s.usedRegKeys.includes(k));
	await unchanged(s, () => byHand(s, A, h1, 'node.takeover', {}, s.time + 60 * MIN), /cannot sign/);
	await unchanged(s, () => send(s, A, 'node.spare', { ...b1, hand: h1.address }), /used by a node before/);
	whole(s);
});

console.log(`\n${pass} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
