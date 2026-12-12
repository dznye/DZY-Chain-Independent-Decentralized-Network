// Several wallets from one backup (site/public/js/app.js dzyOf, Me > Wallets): wallet number n's DZY account comes from the
// same master secret, so one backup and PIN bring every wallet back. Wallet 1 (n = 0) must stay exactly what it always was.
// Run: node wallets.multi.test.mjs
import assert from 'node:assert/strict';
import { deriveDznye, deriveHidden, deriveSecp, newMaster, openSafe, sealSafe } from './src/safe.ts';

let pass = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const master = newMaster();

await test('wallet 1 is unchanged: number 0 makes the very same account as before wallets had numbers', async () => {
	assert.deepEqual(await deriveHidden(master, 0), await deriveHidden(master));
	assert.deepEqual(await deriveDznye(master, 0), await deriveDznye(master));
});

await test('each added wallet has its own DZY account, app key and 0x and Bitcoin keys, the same every time', async () => {
	const seen = new Set();
	for (let n = 0; n < 5; n++) {
		const h = await deriveHidden(master, n), d = await deriveDznye(master, n);
		assert.deepEqual(await deriveHidden(master, n), h, 'the same number makes the same account again');
		for (const a of [h.address, d.address, await deriveSecp(master, 'eth', n), await deriveSecp(master, 'btc', n)]) { assert.ok(!seen.has(a), 'nothing shared between wallets'); seen.add(a); }
	}
});

await test('one backup brings every wallet back: open the backup with the PIN, and wallet 3 is the same account', async () => {
	const pin = 'a-long-test-pin-12', safe = await sealSafe(master, pin), again = await openSafe(safe, pin);
	assert.equal((await deriveHidden(again, 2)).address, (await deriveHidden(master, 2)).address);
});

console.log(`\n${pass} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
