// The fresh chain, dzy-mainnet: every rule the old chain switched on block by block is on from its first blocks; the
// founder's 480,000 DZY, 4% of the 12,000,000 (the 8,500 bought, and 471,500 from the unsold pool at block 2) and nothing more; the supply stays
// 12,000,000; and nothing signed for the old chains goes through on it. Run: node newchain.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey, newLine } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { sleepOn } from './src/sun.ts';
import { produceBlock } from './src/block.ts';
import { commit, seal } from './src/layer.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const CHAIN = 'dzy-mainnet', DZY = 1e8, FOUNDER = L.allocTo('dzy-mainnet'); // owner 1's key line (launch/owners.mjs --write)
const V = await newKey(); // hidden keys (ledger.ts hkOn): every account here is a key line; the chain holds fingerprints only
const [U, ...OWNERS] = await Promise.all(Array.from({ length: 5 }, () => newLine()));
const T0 = 1_800_000_000_000;

/** genesis as launch/sun-genesis.mjs makes it (the founding purchase in two records, as on the old chain), plus a buyer */
async function genesis() {
	const s = await L.sunGenesis({ chain: CHAIN, time: T0, validators: [V.address], seedWait: 0, sales: [
		{ to: FOUNDER, units: 10 * DZY, paid: 1_169_009, proof: 'fiat: the founding purchase (the part locked)', lockYears: 50 },
		{ to: FOUNDER, units: 8_490 * DZY, paid: 998_830_991, proof: 'fiat: the founding purchase (the rest)' },
		{ to: U.address, units: 5_000 * DZY, paid: 600_000_000, proof: 'test buyer' }] });
	seal(s); return { s, t: T0 };
}
const block = async (c, txs = []) => { c.t += 60_000; const m = await produceBlock(c.s, txs, c.t, V); c.s = commit(m.state); return m.block; };
const sign = (c, k, type, data) => L.signHiddenTx(k.line, c.s.accounts[k.address]?.hk?.n ?? 0, { chain: CHAIN, from: k.address, nonce: L.nonceOf(c.s, k.address) + 1, type, data });

await test('every rule is on from the first blocks (none waits for a far block, as on the old chain)', async () => {
	const c = await genesis(); await block(c); await block(c); const s = c.s;
	const on = { exchange: L.exchangeOn(s), shop: L.shopOn(s), reserve: L.reserveOn(s), crew: L.crewOn(s), raffle: L.raffleOn(s), takeover: L.turnsWithout(CHAIN, s.height + 1), sleep: sleepOn(s), resale: L.resaleOn(s), nftItems: L.nftItemsOn(s), orderBtc: L.orderBtcOn(s), biz: L.bizOn(s), checkoutV2: L.checkoutV2(s), unlimited: L.xUnlimited(s), names: L.namesV2On(s), heart: !!s.heart };
	const off = Object.entries(on).filter(([, v]) => !v).map(([k]) => k);
	assert.deepEqual(off, [], 'still off at block 3: ' + off.join(', '));
	assert.equal(L.wdzyOn(s), false, 'wrapped DZY is the owner\'s later choice');
	assert.equal(L.raffleOn(s, 1), false); assert.equal(L.allocFrom(CHAIN), 2);
	return `${Object.keys(on).length} rules on at block ${s.height + 1}`;
});

await test('the founder holds exactly 480,000 DZY (4%) after block 2, from the unsold pool; nothing is made; the reserve may not buy them', async () => {
	const c = await genesis(), pot = c.s.sun.salePot;
	await block(c); const before = L.balanceOf(c.s, FOUNDER, 'DZY'); assert.equal(before, 8_500 * DZY, 'the founding purchase');
	await block(c); await block(c);
	const held = L.balanceOf(c.s, FOUNDER, 'DZY');
	assert.equal(held - before, 471_500 * DZY, 'not the allocation'); assert.equal(held, 480_000 * DZY);
	assert.equal(pot - c.s.sun.salePot, 471_500 * DZY);
	assert.deepEqual(c.s.alloc, { to: FOUNDER, n: 471_500 * DZY, at: 2 });
	assert.equal(L.holdings(c.s).DZY, 12e6 * DZY, 'the 12,000,000');
	assert.equal(L.reserveBarred(c.s, FOUNDER), true); assert.equal(L.reserveBarred(c.s, U.address), false);
	return `${(held / DZY).toLocaleString()} DZY`;
});

await test('four owners license nodes with equal stakes; backups are drawn without repeats, so any three can carry on', async () => {
	const c = await genesis(); await block(c);
	for (const k of OWNERS) await block(c, [await sign(c, U, 'transfer', { asset: 'DZY', to: k.address, amount: 1_100 * DZY })]);
	const hands = [];
	for (const k of OWNERS) { const book = new T.TicketBook(randomBytes(32).toString('hex'), 256), hand = await newKey(); hands.push(hand); await block(c, [await sign(c, k, 'node.register', { amount: 1_000 * DZY, days: 365, root: book.root(0), seed: book.seed, hand: hand.address })]); }
	const live = OWNERS.filter((k) => L.regLive(c.s, k.address)); assert.equal(live.length, 4, 'not every node is licensed');
	{ const txs = []; for (let i = 0; i < 4; i++) txs.push(await L.signTx(hands[i].secret, { chain: CHAIN, from: OWNERS[i].address, nonce: L.nonceOf(c.s, OWNERS[i].address) + 1, type: 'node.checkin', data: { seen: [c.s.height, c.s.last], url: `https://n${i}.example` }, signer: hands[i].address })); await block(c, txs); } // they say they are online
	const w = L.powers(c.s), mine = OWNERS.map((k) => w[k.address] ?? 0);
	const { proposerFor } = await import('./src/block.ts'), h = c.s.height + 1, ranks = [0, 1, 2, 3].map((r) => proposerFor(c.s, h, r));
	assert.equal(new Set(ranks).size, 4, 'the first four ranks are not four different nodes: ' + ranks.map((a) => a.slice(0, 6)).join(', ') + ' powers ' + JSON.stringify(w));
	return `powers ${mine.join(', ')}; ranks 0-3 at the next height are the 4 nodes, each once`;
});

await test('nothing signed for the old chains goes through here (a new chain name in every signature)', async () => {
	const c = await genesis(); await block(c);
	for (const old of ['dznye-mainnet', 'dznye-core', 'dznye-one', 'dznye-net', 'dznye-main']) {
		const tx = await L.signHiddenTx(U.line, c.s.accounts[U.address]?.hk?.n ?? 0, { chain: old, from: U.address, nonce: L.nonceOf(c.s, U.address) + 1, type: 'transfer', data: { asset: 'DZY', to: V.address, amount: DZY } });
		await assert.rejects(() => L.applyTx(c.s, tx, c.t, V.address), /./, `a transaction signed for ${old} went through`);
	}
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
