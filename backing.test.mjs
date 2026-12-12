// A dollar backing promised in the genesis block (dzy-mainnet: $100,000 of company backing behind the founder's 480,000 DZY):
// written in for good (the genesis hash covers it), shown on GET /, never counted as reserve money, and a floor the moving
// price starts from. Run: node chain/backing.test.mjs
import assert from 'node:assert/strict';
await import('./src/ledger.ts');
const { sunGenesis } = await import('./src/sun.ts');
const { startHeart, spotPrice, testHeartFrom } = await import('./src/heart.ts');

const a = '1'.repeat(64), base = { chain: 'dzy-test', time: 1, validators: [a], sales: [{ to: a, units: 8_500e8, paid: 1e9, proof: 'p' }] };
const backing = { usd: 100_000, dzy: 480_000e8, by: 'the company', note: 'behind the founder 480,000 DZY (4%): a floor of $0.2083 each' };
let pass = 0;
const test = async (name, fn) => { await fn(); pass++; console.log('ok  ', name); };

await test('without a backing the genesis is exactly as before (old chains replay)', async () => {
	const g = await sunGenesis(base);
	assert.ok(!('backing' in g.sun));
});
await test('a backing is in the genesis block: the hash covers it, and it is no reserve money', async () => {
	const g0 = await sunGenesis(base), g1 = await sunGenesis({ ...base, backing });
	assert.notEqual(g0.last, g1.last);
	assert.deepEqual(g1.sun.backing, backing);
	assert.equal(g1.sun.salePot, g0.sun.salePot); assert.deepEqual(g1.sun.paid, g0.sun.paid); assert.deepEqual(g1.accounts, g0.accounts);
});
await test('a backing must say how many dollars, behind how many DZY, who backs it, and its terms', async () => {
	for (const bad of [{ ...backing, usd: 0 }, { ...backing, usd: 1.5 }, { ...backing, dzy: 0 }, { ...backing, by: ' ' }, { ...backing, note: '' }, { ...backing, note: 'x'.repeat(201) }, null])
		await assert.rejects(sunGenesis({ ...base, backing: bad }), /backing/);
});
await test('the moving price starts at the backing floor ($100,000 / 480,000 DZY), not under it; without a backing, as before', async () => {
	testHeartFrom('dzy-test', 2, [a]);
	const g0 = await sunGenesis(base), g1 = await sunGenesis({ ...base, backing });
	const before = spotPrice(g0);
	startHeart(g0, 1, 2); startHeart(g1, 1, 2);
	const floor = Math.ceil(100_000e6 / 480_000);
	assert.ok(before < floor, 'the curve alone is under the floor here');
	assert.equal(g0.heart.avg, before * 1000, 'without a backing the average starts where it always did');
	assert.ok(spotPrice(g1) >= floor && spotPrice(g1) < floor * 1.001, `price ${spotPrice(g1)} vs floor ${floor}`);
	assert.ok(g1.heart.avg >= floor * 1000);
	return `price after: $${spotPrice(g1) / 1e6}`;
});
console.log(`\n${pass} tests passed`);
