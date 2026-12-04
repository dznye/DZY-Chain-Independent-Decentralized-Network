// Dollars only (ledger.ts SHOP_FROM): DZY is bought and sold against USDC and USDT alone, at the chain's one price, through the
// shared reserve, like gold; no new personal contracts; and at its block the old ones close into the pool with nothing lost.
// Written as attacks. Run: node shop.test.mjs
import assert from 'node:assert/strict';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { try { const said = await fn(); pass++; console.log('ok  ', name, said ? `(${said})` : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 4).join(' | ')); } };
const DZY = 1e8, [V, A, B, F] = await Promise.all([0, 0, 0, 0].map(() => newKey())), VAULT = '0x' + '11'.repeat(20); let chains = 0, txn = 0;
const IDX = 3, SHOP = 6;
async function fresh(shop = SHOP, coins) {
	const n = 'dznye-shop-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); L.testExchangeFrom(n, 1); L.testExchangeVaults(n, { base: VAULT }); L.testReserveFrom(n, 2); L.testIndexFrom(n, IDX); L.testShopFrom(n, shop, coins); L.testXUnlimitedFrom(n, 1);
	const s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: [{ to: V.address, units: 1_000 * DZY, paid: 10 * DZY, proof: 't' }, { to: F.address, units: 8_000 * DZY, paid: 80 * DZY, proof: 't' }] });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1;
	await send(s, V, 'x.price', { p: { USDC: 1_000_000, USDT: 1_000_000, ETH: 2_000_000_000 } });
	return s;
}
const send = async (s, k, type, data = {}) => { s.time += 1000; const t = await L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data }); return L.applyTx(s, t, s.time, V.address); };
const refused = async (s, k, type, data, why) => { const t = await L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data }), before = JSON.stringify(s); await assert.rejects(() => L.applyTx(s, t, s.time, V.address), why); assert.equal(JSON.stringify(s), before, 'a refused transaction changed something'); };
const block = (s, h) => { L.endBlock(s, h, 0, V.address, s.time); s.height = h; };
const whole = (s) => { const h = L.holdings(s); for (const [id, a] of Object.entries(s.assets)) if (!id.startsWith('x')) assert.equal(h[id] ?? 0, a.supply, id); assert.equal(h.DZY, 12e6 * DZY, 'the 12,000,000 moved'); };
/** every unit of coin in the vaults is someone's free coin, in a lock, or in the pot */
const coins = (s) => { for (const c of ['USDC', 'ETH']) { const v = Object.entries(s.x?.vaults ?? {}).filter(([k]) => k.endsWith(':' + c)).reduce((n, [, x]) => n + x, 0), locks = Object.entries(L.locksOfX(s) ?? {}).filter(([k]) => k.endsWith(':' + c)).reduce((n, [, x]) => n + x, 0); assert.equal(v, (s.assets['x' + c]?.supply ?? 0) + locks + (s.x?.pot?.[c] ?? 0), `${c} not all counted`); } };
const deposit = (s, to, coin, amount) => send(s, V, 'x.deposit', { net: 'base', coin, amount, tx: '0x' + (++txn).toString(16).padStart(64, '0'), to: to.address });
const dzy = (s, k) => L.balanceOf(s, k.address, 'DZY'), free = (s, k, c = 'USDC') => L.balanceOf(s, k.address, 'x' + c);

await test('After its block, USDC buys DZY at the chain\'s price, plainly the buyer\'s: no lock, no claim; the dollars go into the one reserve', async () => {
	const s = await fresh(); block(s, IDX); block(s, SHOP);
	const d0 = dzy(s, A), p0 = s.x?.pot?.USDC ?? 0;
	await deposit(s, A, 'USDC', 100_000_000); // $100
	assert.ok(dzy(s, A) > d0, 'no DZY for dollars'); assert.equal(s.x.pot.USDC - p0, 100_000_000, 'the dollars are not in the reserve');
	assert.equal(Object.keys(L.locksOfX(s) ?? {}).length, 0, 'a lock in the buyer\'s name'); whole(s); coins(s);
	return `$100 bought ${((dzy(s, A) - d0) / DZY).toFixed(2)} DZY`;
});

await test('A coin off the shop list buys nothing: it stays its payer\'s own, to take back; DZY never sells for it', async () => {
	const s = await fresh(SHOP, ['USDC', 'USDT']); block(s, IDX); block(s, SHOP);
	const d0 = dzy(s, A); await deposit(s, A, 'ETH', 10_000_000);
	assert.equal(dzy(s, A), d0, 'a coin off the list bought DZY'); assert.equal(free(s, A, 'ETH'), 10_000_000, 'the ETH is not the payer\'s own');
	await refused(s, A, 'swap', { give: 'xETH', want: 'DZY', amount: 10_000_000, min: 1 }, /./);
	await deposit(s, A, 'USDC', 50_000_000);
	await refused(s, A, 'swap', { give: 'DZY', want: 'xETH', amount: DZY, min: 1 }, /./);
	await refused(s, A, 'x.floor', { coin: 'ETH', dzy: DZY }, /shop list/);
	whole(s); coins(s);
});

await test('ETH is on the list: it buys DZY at its dollar value less the haircut, 1%; a stable counts in full', async () => {
	const s = await fresh(), t = await fresh(); block(s, IDX); block(s, SHOP); block(t, IDX); block(t, SHOP); // (two chains alike: the first buy moves the price)
	const a0 = dzy(s, A), b0 = dzy(t, B);
	await deposit(s, A, 'ETH', 50_000_000); // 0.05 ETH at $2,000 = $100
	await deposit(t, B, 'USDC', 100_000_000);
	const eth = dzy(s, A) - a0, usdc = dzy(t, B) - b0;
	assert.ok(eth > 0, 'ETH bought nothing'); assert.ok(eth < usdc, 'no haircut'); assert.ok(eth / usdc > 0.98 && eth / usdc < 0.995, `haircut off: ${(eth / usdc).toFixed(4)}`);
	whole(s); coins(s);
	return `$100 of ETH bought ${(eth / DZY).toFixed(2)} DZY, $100 of USDC ${(usdc / DZY).toFixed(2)}`;
});

await test('One coin that can fall may not be more than 40% of the reserve past a young reserve: the rest of that deposit stays its payer\'s own', async () => {
	const s = await fresh(); block(s, IDX); block(s, SHOP);
	await deposit(s, B, 'USDC', 20_000_000_000); // $20,000 of stable
	const f0 = dzy(s, F); await deposit(s, F, 'ETH', 2_000_000_000); // 2 ETH = $4,000, under the cap: buys
	assert.ok(dzy(s, F) > f0, 'a deposit under the cap bought nothing');
	const a0 = dzy(s, A); await deposit(s, A, 'ETH', 200_000_000_000); // 200 ETH = $400,000: far more than 40% of the reserve
	if (dzy(s, A) > a0) throw new Error('the cap did not hold');
	assert.ok(free(s, A, 'ETH') > 0, 'the ETH is not the payer\'s own'); whole(s); coins(s);
});

await test('The list upgrades by block: a coin added buys from its block, one dropped stops from its block', async () => {
	assert.deepEqual([...L.shopList('dznye-nowhere', 5)].sort(), ['BTC', 'ETH', 'SOL', 'USDC', 'USDT']);
	const s = await fresh(SHOP, ['USDC']); block(s, IDX); block(s, SHOP);
	const d0 = dzy(s, A); await deposit(s, A, 'ETH', 10_000_000); assert.equal(dzy(s, A), d0, 'ETH bought off the list');
	L.testShopFrom(s.chain, SHOP, ['USDC', 'ETH']); await deposit(s, A, 'ETH', 10_000_000); assert.ok(dzy(s, A) > d0, 'ETH did not buy once listed');
	coins(s);
});

await test('Selling DZY pays dollars at the chain\'s price; the DZY go back to the unsold, none destroyed; the price does not fall', async () => {
	const s = await fresh(); block(s, IDX); block(s, SHOP);
	await deposit(s, A, 'USDC', 100_000_000); const p0 = L.indexPrice(s), unsold0 = s.sun.salePot, d = Math.floor(dzy(s, A) / 2);
	await send(s, A, 'swap', { give: 'DZY', want: 'xUSDC', amount: d, min: 1 });
	assert.ok(free(s, A) > 0, 'no dollars paid'); assert.equal(s.sun.salePot - unsold0, d, 'the DZY did not go back to the unsold');
	assert.ok(L.indexPrice(s) >= p0, 'selling lowered the price'); whole(s); coins(s);
	return `sold ${(d / DZY).toFixed(2)} DZY for $${(free(s, A) / 1e6).toFixed(2)}`;
});

await test('No new personal contracts after its block: no DZY locks, no loans (refused, nothing changes)', async () => {
	const s = await fresh(); block(s, IDX); block(s, SHOP);
	await refused(s, F, 'lock', { amount: 10 * DZY, years: 1 }, /no new locks/);
	await deposit(s, A, 'USDC', 50_000_000);
	await refused(s, A, 'loan.open', { coin: 'USDC', coll: 10_000_000, dusd: 1_000_000 }, /no new loans/);
});

await test('At its block every old contract closes into the pool, once: locked DZY back to their owners, free; coin locks join the reserve; nothing lost or made', async () => {
	const s = await fresh(); // before the index and the reserve's switch: a coin lock in the buyer's name, as the live chain has
	L.testReserveFrom(s.chain, 99); L.testIndexFrom(s.chain, 99);
	await deposit(s, B, 'ETH', 5_000_000);
	const lockedEth = L.lockAt(s, `${B.address}:ETH`); assert.ok(lockedEth > 0, 'no coin lock to close (the test needs one)');
	await send(s, F, 'lock', { amount: 100 * DZY, years: 2 }); await send(s, V, 'lock', { amount: 10 * DZY, years: 5 });
	L.testReserveFrom(s.chain, 2); L.testIndexFrom(s.chain, IDX); block(s, 2); block(s, IDX);
	const f0 = dzy(s, F), v0 = dzy(s, V), b0 = dzy(s, B), pot0 = s.x?.pot?.ETH ?? 0, L0 = s.sun.L;
	assert.ok(L0 >= 110 * DZY);
	block(s, 4); block(s, 5); assert.equal(s.shop, undefined, 'closed before its block');
	block(s, SHOP);
	assert.equal(s.shop, 1);
	assert.equal(dzy(s, F) - f0, 100 * DZY, 'F did not get its locked DZY back'); assert.equal(dzy(s, V) - v0, 10 * DZY, 'V did not get its locked DZY back');
	assert.equal(s.sun.L, 0, 'DZY still locked'); assert.equal(Object.keys(L.locksOfX(s) ?? {}).length, 0, 'a coin lock left');
	assert.equal((s.x.pot.ETH ?? 0) - pot0, lockedEth, 'the locked coin did not join the reserve'); assert.equal(dzy(s, B), b0, 'B lost the DZY it bought');
	whole(s); coins(s);
	const again = JSON.stringify(s); L.endBlock(s, SHOP, 0, V.address, s.time); s.shop = 1; // (a second pass at its height does nothing)
	assert.equal(dzy(s, F) - f0, 100 * DZY);
	return `${(L0 / DZY).toFixed(0)} DZY unlocked to their owners; ${lockedEth} ETH units into the reserve`;
});

await test('Before its block nothing changes: ETH still buys DZY, locks and loans still open', async () => {
	const s = await fresh(50); block(s, IDX);
	const d0 = dzy(s, A); await deposit(s, A, 'ETH', 10_000_000); assert.ok(dzy(s, A) > d0, 'ETH stopped buying before the block');
	await send(s, F, 'lock', { amount: 10 * DZY, years: 1 });
	assert.equal(L.raffleFrom('dznye-mainnet') > 0, true); assert.equal(L.shopFrom('some-other-chain'), Infinity);
	whole(s); coins(s);
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
