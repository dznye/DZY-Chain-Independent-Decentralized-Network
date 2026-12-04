// The raffle chain, step 1 (RAFFLE-CHAIN.md 0): starting a node is a contract. An account locks stake for a fixed term and
// names its node's ticket book; the term cannot be cut short; the machine can be moved; a stolen book never comes back.
// Written as attacks. Run: node raffle.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import { sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 5 }, () => newKey())), [V, A, B, C] = K; let chains = 0;
const key64 = () => randomBytes(32).toString('hex'), book = () => ({ root: key64(), seed: key64() });
const fresh = async (raffle = true) => {
	const n = 'dznye-raffle-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); if (raffle) L.testRaffleFrom(n, 2);
	const s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.slice(0, 4).map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0); return s;
};
const sig = async (s, k, type, data) => L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data });
const send = async (s, k, type, data = {}) => L.applyTx(s, await sig(s, k, type, data), s.time, V.address);
const refused = async (s, k, type, data, why) => { const before = JSON.stringify(s); await assert.rejects(() => send(s, k, type, data), why); assert.equal(JSON.stringify(s), before, 'a refused transaction changed something'); };
const bal = (s, k) => L.balanceOf(s, k.address), whole = (s) => assert.equal(L.holdings(s).DZY, 12e6 * DZY, 'DZY made or lost');
const DAY = 1440;

await test('Off on a chain until its block: a node cannot be started by contract before it', async () => {
	const s = await fresh(false);
	await refused(s, A, 'node.register', { amount: dzy(1_000), days: 365, ...book() }, /raffle chain/);
	for (const t of ['node.move', 'node.stop', 'node.renew']) await refused(s, A, t, {}, /raffle chain/);
	assert.equal(L.raffleFrom('dznye-mainnet'), 28_800, 'the live chain start block is not the one the owner set');
	assert.equal(L.raffleFrom('some-other-chain'), Infinity, 'an unlisted chain has it on');
});

await test('Start a node: 1,000 DZY for 3 years, locked in the owner account\'s own stake; the node is named by its ticket book; nothing is made or lost', async () => {
	const s = await fresh(), b0 = bal(s, A), k = book(), m0 = s.sun.minute;
	await send(s, A, 'node.register', { amount: dzy(1_000), days: 3 * 365, ...k });
	const fee = b0 - dzy(1_000) - bal(s, A); assert.ok(fee >= 0 && fee < dzy(0.01), `more than the stake and its fee left: ${fee}`);
	assert.equal(s.stakes[A.address].bond, dzy(1_000), 'the stake is not the account\'s');
	assert.deepEqual(s.regs[A.address], { amt: dzy(1_000), at: m0, end: m0 + 3 * 365 * DAY, root: k.root, seed: k.seed, n: 0 });
	assert.deepEqual(s.stakes[A.address].kept, [{ n: dzy(1_000), m: m0 + 3 * 365 * DAY }]);
	assert.equal(L.regLive(s, A.address), true); whole(s);
	return `held to chain minute ${m0 + 3 * 365 * DAY}`;
});

await test('Bad contracts are refused and change nothing: too little, more than held, too short, too long, not whole days, bad or equal keys, extra fields, a second node while the first runs', async () => {
	const s = await fresh(), k = book();
	await refused(s, A, 'node.register', { amount: dzy(0.5), days: 365, ...book() }, /at least 1 DZY/);
	await refused(s, A, 'node.register', { amount: dzy(1_000_000), days: 365, ...book() }, /not enough DZY/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 29, ...book() }, /days/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 5 * 365 + 1, ...book() }, /days/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365.5, ...book() }, /days|whole numbers/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: '365', ...book() }, /days/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, root: 'zz', seed: key64() }, /root/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, root: key64(), seed: key64().toUpperCase() }, /seed/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, root: k.root, seed: k.root }, /must differ/);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, ...book(), payTo: B.address }, /not expected/);
	await refused(s, A, 'node.register', { amount: -dzy(10), days: 365, ...book() }, /./);
	await send(s, A, 'node.register', { amount: dzy(10), days: 365, ...k });
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, ...book() }, /already runs a node/);
	whole(s);
});

await test('No early exit: the stake behind a node cannot be taken back before its term ends; stake added beside it can', async () => {
	const s = await fresh();
	await send(s, A, 'node.register', { amount: dzy(1_000), days: 365, ...book() });
	await refused(s, A, 'stake.unbond', { amount: 1 }, /node's term/);
	await send(s, A, 'stake.bond', { amount: dzy(50) });
	await refused(s, A, 'stake.unbond', { amount: dzy(50) + 1 }, /at most 50 DZY/);
	await send(s, A, 'stake.unbond', { amount: dzy(50) });
	assert.equal(s.stakes[A.address].bond, dzy(1_000));
	whole(s);
});

await test('Someone else\'s ticket book or random chain cannot be named for another stake', async () => {
	const s = await fresh(), k = book();
	await send(s, A, 'node.register', { amount: dzy(10), days: 365, ...k });
	await refused(s, B, 'node.register', { amount: dzy(10), days: 365, root: k.root, seed: key64() }, /already named/);
	await refused(s, B, 'node.register', { amount: dzy(10), days: 365, root: key64(), seed: k.seed }, /already named/);
	await refused(s, B, 'node.register', { amount: dzy(10), days: 365, root: k.seed, seed: key64() }, /already named/);
});

await test('A machine lost or stolen: stop it (out of the raffle, stake still held), move to a new machine; the old book is dead for everyone, for good', async () => {
	const s = await fresh(), k1 = book(), k2 = book();
	await send(s, A, 'node.register', { amount: dzy(100), days: 365, ...k1 }); const end = s.regs[A.address].end;
	await send(s, A, 'node.stop');
	assert.equal(L.regLive(s, A.address), false, 'a stopped node is still in the raffle');
	await refused(s, A, 'node.stop', {}, /stopped already/);
	await refused(s, A, 'stake.unbond', { amount: 1 }, /node's term/);
	await refused(s, A, 'node.move', { root: k1.root, seed: key64() }, /new ticket book/);
	await send(s, A, 'node.move', k2);
	assert.equal(L.regLive(s, A.address), true, 'the moved node is not back in the raffle');
	assert.equal(s.regs[A.address].root, k2.root); assert.equal(s.regs[A.address].n, 0); assert.equal(s.regs[A.address].end, end, 'moving changed the term');
	await refused(s, A, 'node.move', { root: k1.root, seed: key64() }, /used by a node before/);
	await refused(s, B, 'node.register', { amount: dzy(10), days: 365, root: key64(), seed: k1.seed }, /used by a node before/);
	await refused(s, B, 'node.move', book(), /runs no node/);
	await refused(s, B, 'node.stop', {}, /runs no node/);
	whole(s);
});

await test('Renew: the term only gets longer, and the same stake stays held to the new end', async () => {
	const s = await fresh();
	await send(s, A, 'node.register', { amount: dzy(100), days: 365, ...book() }); const m = s.sun.minute;
	await refused(s, A, 'node.renew', { days: 100 }, /does not make the term longer/);
	await refused(s, A, 'node.renew', { days: 5 * 365 + 1 }, /days/);
	await send(s, A, 'node.renew', { days: 3 * 365 });
	assert.equal(s.regs[A.address].end, m + 3 * 365 * DAY);
	assert.deepEqual(s.stakes[A.address].kept, [{ n: dzy(100), m: m + 3 * 365 * DAY }]);
	assert.equal(L.keptNow(s, s.stakes[A.address]), dzy(100), 'renewing held the stake twice');
});

await test('When the term ends: out of the raffle, the stake can be taken back as any stake, and the account may start a node again (with new keys)', async () => {
	const s = await fresh(), k = book();
	await send(s, A, 'node.register', { amount: dzy(100), days: 30, ...k });
	s.sun.minute = s.regs[A.address].end; // the chain's clock reaches the end of the term
	assert.equal(L.regLive(s, A.address), false);
	await refused(s, A, 'node.move', book(), /term is over/);
	await refused(s, A, 'node.renew', { days: 365 }, /term is over/);
	await send(s, A, 'stake.unbond', { amount: dzy(60) });
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, ...k }, /used by a node before|already named/);
	await send(s, A, 'node.register', { amount: dzy(10), days: 365, ...book() });
	assert.equal(L.regLive(s, A.address), true);
	whole(s);
});

await test('A key caught cheating can never start a node, and its node leaves the raffle', async () => {
	const s = await fresh();
	await send(s, A, 'node.register', { amount: dzy(100), days: 365, ...book() });
	s.stakes[A.address].tomb = true; // as `evidence` leaves it
	assert.equal(L.regLive(s, A.address), false);
	await refused(s, A, 'node.register', { amount: dzy(10), days: 365, ...book() }, /can never stake again/);
});

await test('Start a node with everything already staked (fromStake): lock-held parts ending sooner are held to the term, the free part too; hours served go on; no early exit', async () => {
	const s = await fresh(), k = book();
	await send(s, A, 'lock', { amount: dzy(1_000), years: 1 }); await send(s, A, 'lock', { amount: dzy(1_000), years: 5 });
	for (const l of s.sun.locks[A.address].list.slice()) await send(s, A, 'lock.stake', { id: l.id });
	await send(s, A, 'stake.bond', { amount: dzy(100) });
	const st = s.stakes[A.address], bond = st.bond, short = Math.min(...st.kept.map((x) => x.m)), long = Math.max(...st.kept.map((x) => x.m)), since = st.since, b0 = bal(s, A);
	assert.equal(bond, dzy(2_100)); assert.equal(L.keptNow(s, st), dzy(2_000));
	await refused(s, A, 'node.register', { fromStake: true, amount: dzy(5), days: 730, ...k }, /name no amount/);
	await refused(s, A, 'node.register', { fromStake: 'yes', days: 730, ...k }, /fromStake/);
	await refused(s, B, 'node.register', { fromStake: true, days: 730, ...book() }, /less than 1 DZY staked/);
	await send(s, A, 'node.register', { fromStake: true, days: 730, ...k });
	const end = s.regs[A.address].end;
	assert.equal(s.regs[A.address].amt, dzy(2_100), 'the node is not backed by everything staked');
	assert.equal(st.bond, bond, 'the stake changed'); assert.equal(st.since, since, 'the hours served started again');
	assert.ok(bal(s, A) > b0 - dzy(0.01), 'DZY left the balance');
	assert.ok(short < end && long > end, 'the test needs one lock ending before the term and one after');
	assert.equal(L.keptNow(s, st), dzy(2_100), 'not all of the stake is held');
	assert.ok(st.kept.every((x) => x.m >= end), 'a part is held for less than the term'); assert.ok(st.kept.some((x) => x.m === long), 'a longer lock was shortened');
	await refused(s, A, 'stake.unbond', { amount: 1 }, /node's term/);
	s.sun.minute = end; await send(s, A, 'stake.unbond', { amount: dzy(1_100) }); // the term is over: the parts held only by it come free
	await refused(s, A, 'stake.unbond', { amount: 1 }, /came from a lock/); // the 5-year lock still holds its part
	whole(s);
});

await test('A node names its vault key: checked, one per node; the chain lists every live one, by stake, in ascending order; the owner can change it', async () => {
	const s = await fresh(), va = '0x' + 'ab'.repeat(20), vb = '0x' + '12'.repeat(20);
	await refused(s, A, 'node.register', { amount: dzy(300), days: 365, ...book(), vault: 'nope' }, /vault/);
	await refused(s, A, 'node.register', { amount: dzy(300), days: 365, ...book(), vault: '0x' + '00'.repeat(20) }, /zero/);
	await send(s, A, 'node.register', { amount: dzy(300), days: 365, ...book(), vault: '0x' + 'AB'.repeat(20) });
	await refused(s, B, 'node.register', { amount: dzy(100), days: 365, ...book(), vault: va }, /already another node/);
	await send(s, B, 'node.register', { amount: dzy(100), days: 365, ...book(), vault: vb });
	assert.deepEqual(L.vaultSigners(s), { keys: [vb, va], powers: [100, 300] });
	await refused(s, A, 'node.vault', { vault: va }, /already/); await refused(s, C, 'node.vault', { vault: '0x' + '34'.repeat(20) }, /runs no node/);
	const vc = '0x' + '56'.repeat(20); await send(s, A, 'node.vault', { vault: vc });
	await send(s, B, 'node.stop');
	assert.deepEqual(L.vaultSigners(s), { keys: [vc], powers: [300] }, 'a stopped node still signs');
	await send(s, A, 'node.move', book()); assert.deepEqual(L.vaultSigners(s).keys, [], 'a moved node kept its old vault key');
});

await test('Starting nodes moves only the starter\'s own DZY: 200 random contracts, moves, stops and renewals by four accounts', async () => {
	const s = await fresh(), who = [A, B, C, V]; let ok = 0, no = 0;
	for (let i = 0; i < 200; i++) {
		const k = who[i % 4], r = Math.random(), others = who.filter((x) => x !== k).map((x) => bal(s, x));
		const [type, data] = r < 0.35 ? ['node.register', { amount: dzy(1 + Math.floor(Math.random() * 300)), days: 30 + Math.floor(Math.random() * 2000), ...book() }]
			: r < 0.55 ? ['node.move', book()] : r < 0.7 ? ['node.stop', {}] : r < 0.85 ? ['node.renew', { days: 30 + Math.floor(Math.random() * 2000) }] : ['stake.unbond', { amount: dzy(1) }];
		try { await send(s, k, type, data); ok++; } catch { no++; }
		assert.deepEqual(who.filter((x) => x !== k).map((x) => bal(s, x)), others, 'someone else\'s DZY moved');
		if (Math.random() < 0.1) s.sun.minute += 200 * DAY; // time passes
		whole(s);
	}
	return `${ok} went through, ${no} refused`;
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
