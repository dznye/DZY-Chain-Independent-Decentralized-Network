// The founder allocation (ledger.ts ALLOC_FROM): at one block, DZY move once from the unsold pool of the sale to the founder
// account; nothing is made (12,000,000 exact, nobody can mint or pay from the treasury); it counts as unbacked; and that
// account's DZY cannot be sold into the reserve. Run: node alloc.test.mjs
import assert from 'node:assert/strict';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { try { const said = await fn(); pass++; console.log('ok  ', name, said ? `(${said})` : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 4).join(' | ')); } };
const DZY = 1e8, [V, A, F] = await Promise.all([0, 0, 0].map(() => newKey())), VAULT = '0x' + '11'.repeat(20); let chains = 0, txn = 0;
const IDX = 3, SHOP = 4, ALLOC = 6, GIVE = 591_500 * DZY;
async function fresh(alloc = ALLOC) {
	const n = 'dznye-alloc-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); L.testExchangeFrom(n, 1); L.testExchangeVaults(n, { base: VAULT }); L.testReserveFrom(n, 2); L.testIndexFrom(n, IDX); L.testShopFrom(n, SHOP); L.testXUnlimitedFrom(n, 1);
	L.testAllocFrom(n, alloc, F.address, GIVE);
	const s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: [{ to: V.address, units: 1_000 * DZY, paid: 10 * DZY, proof: 't' }, { to: F.address, units: 8_500 * DZY, paid: 85 * DZY, proof: 't' }] });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1;
	await send(s, V, 'x.price', { p: { USDC: 1_000_000, USDT: 1_000_000, ETH: 2_000_000_000 } });
	return s;
}
const send = async (s, k, type, data = {}) => { s.time += 1000; const t = await L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data }); return L.applyTx(s, t, s.time, V.address); };
const block = (s, h) => { L.endBlock(s, h, 0, V.address, s.time); s.height = h; };
const whole = (s) => { const h = L.holdings(s); assert.equal(h.DZY, 12e6 * DZY, 'the 12,000,000 moved'); };
const deposit = (s, to, coin, amount) => send(s, V, 'x.deposit', { net: 'base', coin, amount, tx: '0x' + (++txn).toString(16).padStart(64, '0'), to: to.address });
const dzy = (s, k) => L.balanceOf(s, k.address, 'DZY');

await test('at its block the founder account gets exactly 591,500 DZY from the unsold pool, once; the 12,000,000 stay exact', async () => {
	const s = await fresh(); for (let h = 2; h < ALLOC; h++) block(s, h);
	const f0 = dzy(s, F), pot0 = s.sun.salePot, sold0 = s.sun.sold; assert.equal(s.alloc, undefined);
	block(s, ALLOC);
	assert.equal(dzy(s, F) - f0, GIVE, 'not the exact amount'); assert.equal(pot0 - s.sun.salePot, GIVE, 'not from the unsold pool'); assert.equal(s.sun.sold, sold0, 'it counted as sold');
	assert.deepEqual(s.alloc, { to: F.address, n: GIVE, at: ALLOC }); whole(s);
	block(s, ALLOC + 1); L.endBlock(s, ALLOC, 0, V.address, s.time); assert.equal(dzy(s, F) - f0, GIVE, 'it was made twice');
	return `${(GIVE / DZY).toLocaleString()} DZY moved`;
});

await test('before its block nothing moves, and no other chain has it', async () => {
	const s = await fresh(); const f0 = dzy(s, F); for (let h = 2; h < ALLOC; h++) block(s, h);
	assert.equal(dzy(s, F), f0); assert.equal(L.allocFrom('dznye-mainnet') > 0, true); assert.equal(L.allocFrom('some-other-chain'), Infinity);
});

await test('sealed: nobody can make DZY or pay from the treasury, the allocation account included; the total never changes', async () => {
	const s = await fresh(); for (let h = 2; h <= ALLOC; h++) block(s, h);
	for (const who of [F, V, A]) {
		await assert.rejects(() => send(s, who, 'mint', { asset: 'DZY', to: who.address, amount: DZY }), /./);
		await assert.rejects(() => send(s, who, 'treasury.spend', { to: who.address, amount: DZY, reason: 'x' }), /./);
	}
	await assert.rejects(() => send(s, F, 'asset.create', { symbol: 'DZY', name: 'another DZY', supply: 1_000_000, mintable: false, decimals: 8 }), /./);
	whole(s);
});

await test('the allocation adds nothing to what the reserve owes: the price does not move, and the DZY count as unbacked', async () => {
	const a = await fresh(ALLOC), b = await fresh(1e9); for (const s of [a, b]) { for (let h = 2; h < ALLOC; h++) block(s, h); await deposit(s, A, 'USDC', 100_000_000); }
	const p0 = L.indexPrice(b), u0 = b.x.unbacked ?? 0; block(a, ALLOC); block(b, ALLOC);
	assert.equal(L.indexPrice(a), p0, 'the price moved'); assert.equal((a.x.unbacked ?? 0) - u0, GIVE, 'not counted as unbacked');
});

await test('the allocation account cannot sell DZY into the reserve (floor, swap); anyone else still can; it can still send and spend', async () => {
	const s = await fresh(); for (let h = 2; h < ALLOC; h++) block(s, h);
	await deposit(s, A, 'USDC', 100_000_000); block(s, ALLOC);
	await send(s, A, 'x.floor', { coin: 'USDC', dzy: 10 * DZY }); // anyone else sells as before
	const before = JSON.stringify(s);
	await assert.rejects(() => send(s, F, 'x.floor', { coin: 'USDC', dzy: 10 * DZY }), /not for sale into the reserve/);
	await assert.rejects(() => send(s, F, 'swap', { give: 'DZY', want: 'xUSDC', amount: 10 * DZY, min: 1 }), /./);
	const a0 = dzy(s, A); await send(s, F, 'transfer', { asset: 'DZY', to: A.address, amount: 5 * DZY }); assert.equal(dzy(s, A) - a0, 5 * DZY);
	whole(s);
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
