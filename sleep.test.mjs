// Sleeping when idle (sun.ts SLEEP), written as checks and attacks: off until its block; a quiet chain makes a block only
// every few minutes, and that block runs the minutes between, so the Sun keeps the clock's time; nobody who acts in the
// waking block gets into a slept minute's raffle; no winner's time to answer starts in the past; another copy replays it
// to the same fingerprint. Run: node sleep.test.mjs
import assert from 'node:assert/strict';
import { canon, newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import { produceBlock, verifyBlock } from './src/block.ts';
import { testDripCap } from './src/sun.ts';
import { NodeCore } from './src/node.ts';
import { Sequencer } from './src/sequencer.ts';
import { commit, seal } from './src/layer.ts';

globalThis.DZNYE_ROOT_CHECK = true;
let pass = 0, failed = 0;
const test = async (name, fn) => { try { const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, MIN = 60_000, T0 = 1_800_000_000_000;
const [V, A, B] = await Promise.all([0, 0, 0].map(() => newKey()));
let chains = 0;
/** a chain with the Sun; `lockers`: V and A take part in the raffle; `sleep`: the block sleeping starts at (null: never) */
async function fresh({ lockers = true, sleep = 1, heart = false, name, seedWait = 0 } = {}) {
	const chain = name ?? `dznye-sleep-t${++chains}`;
	L.testCrewFrom(chain, 1); L.testSleepFrom(chain, sleep); testDripCap(chain, Infinity); // no fees here: the Sun's own drip fills the raffle if (heart) H.testHeartFrom(chain, 2, [V.address]);
	const s = await L.sunGenesis({ chain, time: T0, validators: [V.address], seedWait, sales: [V, A, B].map((k) => ({ to: k.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 't', ...(lockers && k !== B ? { lockYears: 5 } : {}) })) });
	seal(s); return s;
}
const sign = (s, k, type, data = {}, plus = 1) => L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + plus, type, data });
/** make the block of minute `m` (counted from the start), and have a second copy check it */
async function at(c, m, txs = []) {
	const made = await produceBlock(c.a, txs, T0 + m * MIN, V);
	c.a = commit(made.state); c.b = commit(await verifyBlock(c.b, JSON.parse(JSON.stringify(made.block))));
	assert.equal(c.a.last, c.b.last);
	return made.block;
}
const pair = async (opts) => { const s = await fresh(opts); const b = structuredClone(s); seal(b); return { a: s, b }; };
// (work: pay by work counts the blocks really made, so it is left out)
const sunPart = (s) => { const { rounds, work, ...sun } = s.sun; return canon({ sun, accounts: s.accounts, treasury: s.treasury, fee: s.fee }); };

await test('the live chain from its block, any other chain never; and off on a chain until its block', async () => {
	assert.equal(L.sleepFrom('dznye-mainnet'), 28_363); assert.equal(L.sleepFrom('any-other-chain'), Infinity);
	const c = await pair({ sleep: 3 });
	await at(c, 1); await at(c, 9); assert.equal(c.a.sun.minute, 2, 'before the block: one minute a block, however long it stood');
	await at(c, 19); assert.equal(c.a.sun.minute, 12, 'from the block on: the minutes slept through pass too');
});

await test('before its block nothing changes: the same fingerprint as a chain that never sleeps', async () => {
	const go = async (sleep) => { const s = await fresh({ name: 'dznye-sleep-same', sleep }); const c = { a: s, b: structuredClone(s) }; seal(c.b); for (const m of [1, 2, 7, 8, 30]) await at(c, m); return L.stateRoot(c.a); };
	assert.equal(await go(null), await go(1_000));
});

await test('one block after five quiet minutes leaves the Sun exactly where five empty blocks would', async () => {
	for (const heart of [false, true]) {
		const slow = await pair({ lockers: false, sleep: null, heart }), fast = await pair({ lockers: false, sleep: 1, heart });
		fast.a.chain = fast.b.chain = slow.a.chain; // the same chain, so the same fingerprints can be asked of both
		L.testCrewFrom(slow.a.chain, 1); L.testSleepFrom(slow.a.chain, null); if (heart) H.testHeartFrom(slow.a.chain, 2, [V.address]);
		for (let m = 1; m <= 60; m++) await at(slow, m);
		L.testSleepFrom(slow.a.chain, 1);
		for (const m of [1, 2, 3, 4, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]) await at(fast, m);
		assert.equal(fast.a.sun.minute, 60); assert.equal(slow.a.sun.minute, 60);
		assert.equal(sunPart(fast.a), sunPart(slow.a), heart ? 'with the Heart upgrade' : 'plain Sun');
		L.testSleepFrom(slow.a.chain, null);
	}
});

await test('a long standstill passes at most maxCatchUp minutes with one block', async () => {
	const c = await pair(); await at(c, 1); await at(c, 10_000);
	assert.equal(c.a.sun.minute, 1 + L.SLEEP.maxCatchUp); assert.equal(c.a.sun.stamp, Math.floor((T0 + 10_000 * MIN) / MIN));
});

await test('attack: locking in the waking block buys no place in any slept minute\'s raffle', async () => {
	const c = await pair(); await at(c, 1);
	const before = c.a.sun.W;
	await at(c, 10, [await sign(c.a, B, 'lock', { amount: 4_000 * DZY, years: 100 })]);
	assert.ok(c.a.sun.W > before, 'the lock was made');
	const rounds = Object.entries(c.a.sun.rounds).map(([m, r]) => [Number(m), r]);
	for (const [m, r] of rounds) {
		if (m < 9) { assert.equal(r.W, before, `minute ${m} was slept through: its lockers are those from before`); assert.ok(!r.winners || !r.winners.includes(B.address), `the newcomer won minute ${m}`); }
	}
	assert.ok(rounds.some(([m]) => m < 9), 'slept minutes had raffles');
	assert.ok(c.a.sun.rounds['9'].W > before, 'the waking minute counts the new lock, as any block does');
});

await test('no winner is drawn in a slept minute: every winner gets the whole time to answer', async () => {
	const c = await pair(); await at(c, 1); await at(c, 10);
	const drawn = Object.entries(c.a.sun.rounds).filter(([m, r]) => Number(m) >= 1 && r.winners).map(([, r]) => r); // (minute 0's was drawn by the first block)
	assert.ok(drawn.length >= 9, 'every slept minute\'s round was drawn by the waking block');
	for (const r of drawn) assert.ok(r.at >= c.a.sun.minute - 1, `drawn at chain minute ${r.at}, now ${c.a.sun.minute}`);
	const mine = L.openTickets(c.a, A.address).filter((t) => Number(t.round) >= 1); // (minute 0's was drawn long before: its time to answer rightly ends first)
	if (mine.length) { await at(c, 15, [await sign(c.a, A, 'ticket.answer', mine[0])]); assert.ok(!L.openTickets(c.a, A.address).some((t) => t.round === mine[0].round && t.n === mine[0].n)); }
	return `${mine.length} tickets for one locker`;
});

await test('the waiting room: asleep until the idle minutes pass, awake at once for a transaction, and what it took fits its block', async () => {
	for (const heart of [false, true]) {
		const s = await fresh({ heart }), check = structuredClone(s); seal(check);
		const q = new Sequencer(s, V); let copy = check;
		const take = async (b) => { assert.ok(b, 'a block was due'); copy = commit(await verifyBlock(copy, JSON.parse(JSON.stringify(b)))); assert.equal(copy.last, q.state.last); };
		await take(await q.produce(T0 + 5 * MIN));
		if (heart) await take(await q.produce(T0 + 10 * MIN));
		const base = Math.floor(q.state.time / MIN) * MIN, h = q.state.height;
		for (let m = 1; m < L.SLEEP.idleMinutes; m++) assert.equal(await q.produce(base + m * MIN), null, `asleep at +${m}`);
		await take(await q.produce(base + L.SLEEP.idleMinutes * MIN));
		assert.equal(q.state.height, h + 1);
		const t = q.state.time + 3 * MIN, before = q.state.sun.minute;
		await q.submit(await sign(q.state, B, 'transfer', { asset: 'DZY', to: A.address, amount: DZY }), t);
		await q.submit(await sign(q.state, B, 'lock', { amount: 100 * DZY, years: 2 }, 2), t + 500);
		const b = await q.produce(t + 1000); await take(b);
		assert.equal(b.txs.length, 2, 'both transactions are in the block'); assert.equal(q.state.sun.minute, before + 3); assert.equal(q.waiting, 0);
	}
});

await test('a Bitcoin block that readies a draw wakes the next minute, not the idle one', async () => {
	const s = await fresh({ seedWait: 60 }), q = new Sequencer(s, V);
	assert.ok(await q.produce(T0 + 5 * MIN));
	const u = q.state.sun, next = (u.stamp + 1) * MIN;
	u.btc = { height: 100, hash: 'a'.repeat(64), time: 0, recent: [[100, 'a'.repeat(64)]] };
	u.rounds = { 3: { prize: 1, k: 1, W: u.W } };
	assert.equal(L.drawDue(q.state), false, 'a round with no Bitcoin tip waits for its own time');
	u.rounds[3].bh = 100; assert.equal(L.drawDue(q.state), false, 'its Bitcoin block is not out yet');
	assert.equal(await q.produce(next), null);
	u.rounds[3].bh = 99; assert.equal(L.drawDue(q.state), true);
	delete u.rounds[3]; // (made by hand: only the question is tested)
});

await test('the node asleep still asks to be woken next minute, so headers, prices and payments are watched for', async () => {
	const chain = `dznye-sleep-node`; L.testSleepFrom(chain, 1);
	const sun = { chain, time: Date.now(), validators: [V.address], seedWait: 60, sales: [{ to: V.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 't' }] };
	const blocks = new Map(), wakes = []; let state = null;
	const store = { loadState: () => state, commit: (b, s) => { blocks.set(b.height, b); state = s; }, queueAdd() {}, queueList: () => [], queueDrop() {}, block: (h) => blocks.get(h) ?? null, blocks: () => [], noteGet: () => null, noteSet() {} };
	const core = new NodeCore({ sun, chain, validators: [V.address], validator: V }, store, async (ms) => { wakes.push(ms); });
	await core.start(); assert.ok(!core.broken, core.broken); wakes.length = 0;
	await core.tick();
	assert.equal(blocks.size, 0, 'nothing is due yet: no block');
	assert.ok(wakes.length === 1 && wakes[0] > 0 && wakes[0] <= 60_050, `woken within the minute: ${wakes}`);
});

console.log(`\n${pass} sleep tests passed${failed ? `, ${failed} FAILED` : ''}`); if (failed) process.exit(1);
