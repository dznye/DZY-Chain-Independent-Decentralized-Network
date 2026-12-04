// The raffle chain, step 3 (RAFFLE-CHAIN.md 0): who is in the draw. Only nodes started by contract; a node shows it is up with
// its hand key, which signs check-ins and nothing else; the Sun's raffle is drawn from the chain's own random value, not
// Bitcoin. Written as attacks. Run: node draw.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { produceBlock, verifyBlock } from './src/block.ts';
import { commit, seal } from './src/layer.ts';
import { sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 5 }, () => newKey())), [V, A, B, C] = K; let chains = 0;
const HANDS = await Promise.all(Array.from({ length: 6 }, () => newKey()));
const key64 = () => randomBytes(32).toString('hex'), book = () => ({ root: key64(), seed: key64() });
const clone = (x) => JSON.parse(JSON.stringify(x)), copy = (x) => { const c = clone(x); seal(c); return c; };
const fresh = async (seedWait = 0) => {
	const n = 'dznye-draw-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2);
	const s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait, sales: K.slice(0, 4).map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0); return s;
};
const tx = async (s, k, type, data = {}, signer) => L.signTx((signer ?? k).secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data, ...(signer ? { signer: signer.address } : {}) });
const send = async (s, k, type, data = {}, signer) => L.applyTx(s, await tx(s, k, type, data, signer), s.time, V.address);
const refused = async (s, k, type, data, why, signer) => { const before = JSON.stringify(s); await assert.rejects(async () => send(s, k, type, data, signer), why); assert.equal(JSON.stringify(s), before, 'a refused transaction changed something'); };
const checkin = (s, k, hand, url) => send(s, k, 'node.checkin', { seen: [s.height, s.last], ...(url ? { url } : {}) }, hand);
const whole = (s) => assert.equal(L.holdings(s).DZY, 12e6 * DZY, 'DZY made or lost');

await test('The hand key checks the node in, and does nothing else: it cannot send, stake, stop, move or pay for anyone', async () => {
	const s = await fresh(), h = HANDS[0];
	await send(s, A, 'node.register', { amount: dzy(100), days: 365, ...book(), hand: h.address });
	await checkin(s, A, h, 'https://a.example');
	assert.equal(s.nodes[A.address].url, 'https://a.example'); assert.ok(L.isOnline(s, A.address));
	s.time += L.RULES.checkinGapMs;
	await refused(s, A, 'transfer', { asset: 'DZY', to: h.address, amount: dzy(1) }, /hand key only checks in/, h);
	await refused(s, A, 'stake.unbond', { amount: 1 }, /hand key only checks in/, h);
	await refused(s, A, 'node.stop', {}, /hand key only checks in/, h);
	await refused(s, A, 'node.move', book(), /hand key only checks in/, h);
	await refused(s, A, 'node.register', { amount: dzy(1), days: 30, ...book() }, /hand key only checks in/, h);
	await refused(s, B, 'node.checkin', { seen: [s.height, s.last] }, /cannot sign for that account/, h); // not B's hand
	whole(s);
});

await test('Bad hand keys are refused: the account itself, one of its own keys, another node\'s, a moved node\'s old one', async () => {
	const s = await fresh(), [h1, h2] = HANDS.slice(1, 3);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, ...book(), hand: A.address }, /not the account itself/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, ...book(), hand: 'zz' }, /hand/);
	await send(s, A, 'node.register', { amount: dzy(10), days: 365, ...book(), hand: h1.address });
	await refused(s, B, 'node.register', { amount: dzy(10), days: 365, ...book(), hand: h1.address }, /already named by a node/);
	await refused(s, A, 'node.move', { ...book(), hand: h1.address }, /new hand key|already named by a node/);
	await send(s, A, 'node.move', { ...book(), hand: h2.address });
	await refused(s, A, 'node.checkin', { seen: [s.height, s.last] }, /cannot sign for that account/, h1); // the old hand is dead
	await refused(s, B, 'node.register', { amount: dzy(10), days: 365, ...book(), hand: h1.address }, /used by a node before/);
	await checkin(s, A, h2);
});

await test('A stopped node\'s hand key cannot check in, and a node that is not checked in is not in the draw', async () => {
	const s = await fresh(), h = HANDS[3];
	await send(s, A, 'node.register', { amount: dzy(100), days: 365, ...book(), hand: h.address });
	await send(s, A, 'node.stop');
	await refused(s, A, 'node.checkin', { seen: [s.height, s.last] }, /not in the raffle/, h);
	assert.equal(L.isCandidate(s, A.address), false);
});

await test('Only started nodes are drawn: staked accounts without a node, and the founder without one, are left out; a stopped node leaves at once', async () => {
	const s = await fresh(), [ha, hb] = HANDS.slice(4, 6);
	await send(s, C, 'stake.bond', { amount: dzy(2_000) }); // staked, but no node: never drawn under these rules
	await send(s, A, 'node.register', { amount: dzy(500), days: 365, ...book(), hand: ha.address });
	await send(s, B, 'node.register', { amount: dzy(300), days: 365, ...book(), hand: hb.address });
	await checkin(s, A, ha, 'https://a.example'); await checkin(s, B, hb, 'https://b.example');
	assert.equal(L.isCandidate(s, C.address), false, 'a stake with no node is in the draw');
	assert.equal(L.isCandidate(s, V.address), false, 'the founder with no node is in the draw');
	const crew = L.nextValidators(s, s.height + 1, s.time).validators.slice().sort();
	assert.deepEqual(crew, [A.address, B.address].sort(), 'the crew is not the started nodes');
	await send(s, A, 'node.stop');
	assert.deepEqual(L.nextValidators(s, s.height + 1, s.time).validators, [B.address], 'a stopped node is still drawn');
	whole(s);
});

await test('The switch-over: the old validators carry on until a started node shows it is up; then the draw moves to started nodes', async () => {
	const s = await fresh(), h = await newKey();
	assert.deepEqual(L.nextValidators(s, s.height + 1, s.time).validators, [V.address]);
	await send(s, A, 'node.register', { amount: dzy(100), days: 365, ...book(), hand: h.address });
	assert.ok(L.isCandidate(s, A.address));
	assert.deepEqual(L.nextValidators(s, s.height + 1, s.time).validators, [V.address], 'blocks went to a node that never showed it is up');
	await checkin(s, A, h, 'https://a.example');
	assert.deepEqual(L.nextValidators(s, s.height + 1, s.time).validators, [A.address], 'the draw did not move to the started node');
});

await test('The Sun\'s raffle is drawn from the chain\'s own random value, two periods after its round, never from Bitcoin', async () => {
	const tb = new T.TicketBook(randomBytes(32).toString('hex'), 256); let s = await fresh(5);
	await send(s, V, 'node.register', { amount: dzy(1_000), days: 365, root: tb.root(0), seed: tb.seed });
	await send(s, A, 'lock', { amount: dzy(1_000), years: 1 }); seal(s);
	const step = async (ms) => { const r = await produceBlock(s, [], s.time + ms, V, 0, false, tb); s = commit(r.state); return r.block; };
	for (let i = 0; i < 3; i++) await step(61_000); // a few chain minutes: rounds are made
	const made = Object.values(s.sun.rounds);
	assert.ok(made.length > 0, 'no rounds were made');
	for (const r of made) { assert.equal(r.bh, undefined, 'a round waits for Bitcoin'); assert.ok(Number.isSafeInteger(r.e), 'a round has no period'); }
	assert.ok(made.every((r) => !r.winners), 'a round was drawn before its seed existed');
	s.sun.btc = { height: 900_000, hash: 'ab'.repeat(32), recent: [[900_001, 'cd'.repeat(32)]] }; // Bitcoin moves: nothing may follow it
	for (let i = 0; i < 25; i++) await step(61_000); // past two periods
	const drawn = Object.values(s.sun.rounds).filter((r) => r.winners);
	assert.ok(drawn.length > 0, 'no round was drawn');
	for (const r of drawn) assert.match(r.src, /^rnd:/, `a round was drawn from ${r.src}`);
	whole(s);
	return `${drawn.length} rounds drawn from the chain's own value`;
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
