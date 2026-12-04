// The NFT upgrade (blobs.ts nftUpOn), from a set block: files kept by the month, looks up to 32 KB at 2 µ$ a byte, an NFT
// made for $0.01 in DZY. Before that block, everything is exactly as it was. Written as attacks, like the other tests.
// Run: node nftup.test.mjs
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as F from './src/blobs.ts';
import { explain } from './src/plain.ts';
import { produceBlock, replay, verifyBlock } from './src/block.ts';
import { commit, seal } from './src/layer.ts';

let pass = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e).toString().split('\n').slice(0, 4).join('\n')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), FEE = 5_000; // what a transaction's own fee may add, at most, here
const K = await Promise.all(Array.from({ length: 4 }, () => newKey())), [V, A, B] = K;
let chains = 0;
/** a test chain with the Heart rules; the NFT upgrade from block `up` */
async function chain(up) {
	const name = 'dznye-nftup-t' + ++chains; L.testCrewFrom(name, 1); H.testHeartFrom(name, 2, [V.address]); F.testNftUpFrom(name, up);
	const s = await L.sunGenesis({ chain: name, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 50, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; assert.ok(s.heart); return s;
}
const send = async (s, k, type, data = {}, side) => { s.time += 1000; const tx = await L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data }); return L.applyTx(s, side === undefined ? tx : { ...tx, side }, s.time, V.address); };
const refused = async (s, k, type, data, why) => { const before = JSON.stringify(s), t = s.time; await assert.rejects(() => send(s, k, type, data), why); s.time = t; assert.equal(JSON.stringify(s), before, 'a refused transaction changes nothing'); };
const bal = (s, k) => L.balanceOf(s, k.address, 'DZY');
const near = (paid, want, what) => assert.ok(paid >= want && paid < want + FEE, `${what}: paid ${paid}, the price is ${want}`);
/** a small file in the blocks, written whole (its parts in later blocks) */
async function put(s, k, bytes, term) { const p = F.parts(bytes, 'image/webp'); await send(s, k, 'blob.in', { ...p.open, ...term }); for (const x of p.parts) { s.height++; await send(s, k, 'blob.part', x.data, x.side); } return p.id; }
const lookOf = (n) => { const b = Buffer.alloc(n); Buffer.from('RIFF').copy(b, 0); b.writeUInt32LE(n - 8, 4); Buffer.from('WEBPVP8 ').copy(b, 8); return b.toString('base64'); };

await test('before the switch block nothing changes: no months, looks at most 4 KB at 5 µ$ a byte, files by the byte, an NFT costs 1 DZY', async () => {
	const s = await chain(1_000);
	const p = F.parts(randomBytes(30_000), 'image/webp');
	await refused(s, A, 'blob.in', { ...p.open, months: 3 }, /"months" is not expected here/);
	const id = await put(s, A, randomBytes(30_000), { years: 1 });
	await refused(s, A, 'blob.look', { id, t: 'image/webp', b: lookOf(8_000) }, /at most 4096 bytes|transaction too big/); // too big for a transaction, before the upgrade
	const a0 = bal(s, A); await send(s, A, 'blob.look', { id, t: 'image/webp', b: lookOf(4_000) });
	near(a0 - bal(s, A), L.usdCost(s, 'DZY', F.lookUsd(4_000)) * H.keptTimes(s), 'a 4 KB look, old price');
	const b0 = bal(s, A); await send(s, A, 'nft.make', { blob: id, symbol: 'ART', name: 'old', copies: 10 });
	near(b0 - bal(s, A), L.RULES.assetFee, 'an NFT before the upgrade');
});

await test('from the switch block: a file kept by the month, at the year\'s price by the month, and renewed by the month', async () => {
	const s = await chain(2), bytes = 60_000;
	const a0 = bal(s, A), id = await put(s, A, randomBytes(bytes), { months: 1 }), start = s.blobs[id].at;
	assert.equal(s.blobs[id].until - start, F.BLOB.yearMs / 12, 'kept one month');
	assert.ok(a0 - bal(s, A) >= L.usdCost(s, 'DZY', F.usdForMonths('in', F.blocksOf(bytes), 1)) + F.BLOB.bond, 'paid a month (in whole 4 KB blocks) and the deposit');
	assert.equal(F.blocksOf(bytes), 61_440, 'paid as 15 blocks of 4 KB');
	assert.equal(F.usdForMonths('in', bytes, 12), F.usdFor('in', bytes, 1), 'twelve months cost a year');
	const r0 = bal(s, B), until0 = s.blobs[id].until; await send(s, B, 'blob.renew', { id, months: 6 });
	assert.equal(s.blobs[id].until - until0, F.BLOB.yearMs / 2, 'anyone renews: six months more');
	near(r0 - bal(s, B), L.usdCost(s, 'DZY', F.usdForMonths('in', F.blocksOf(bytes), 6)), 'six months');
	await send(s, A, 'blob.renew', { id, years: 1 }); // years still work
	await refused(s, A, 'blob.renew', { id, months: 1, years: 1 }, /years or months, not both/);
	await refused(s, A, 'blob.renew', { id, months: 0 }, /months: 1 to 1200/);
	await refused(s, A, 'blob.renew', { id, months: 1_201 }, /months: 1 to 1200/);
	await refused(s, A, 'blob.renew', { id, months: 1.5 }, /whole numbers|months: 1 to 1200/);
});

await test('from the switch block: a look up to 32 KB at $0.001 for each 4 KB, paid once; bigger is refused', async () => {
	const s = await chain(2), id = await put(s, A, randomBytes(40_000), { months: 12 });
	await refused(s, A, 'blob.look', { id, t: 'image/webp', b: lookOf(32_769) }, /at most 32768 bytes|transaction too big|not such a picture/);
	await refused(s, A, 'blob.look', { id, t: 'image/webp', b: lookOf(40_000) }, /transaction too big|at most 32768/);
	const a0 = bal(s, A); await send(s, A, 'blob.look', { id, t: 'image/webp', b: lookOf(32_000) });
	near(a0 - bal(s, A), L.usdCost(s, 'DZY', F.lookUsdAt(32_000, true)) * H.keptTimes(s), 'a 32 KB look');
	assert.equal(F.lookUsdAt(32_000, true), 8_000, '8 blocks of 4 KB: $0.008, once');
	assert.equal(F.lookUsdAt(4_000, true), 1_000, 'a 4 KB one: $0.001');
	assert.equal(F.lookUsdAt(4_097, true), 2_000, 'a byte over 4 KB is two blocks');
	assert.ok(s.looks[id].b.length > 40_000, 'kept by the chain');
});

await test('from the switch block: making an NFT costs $0.01 in DZY, whatever the copies; a plain token still costs 1 DZY', async () => {
	const s = await chain(2), id = await put(s, A, randomBytes(20_000), { months: 1 });
	const a0 = bal(s, A); await send(s, A, 'nft.make', { blob: id, symbol: 'ART', name: 'new', copies: 1_000 });
	const want = L.usdCost(s, 'DZY', F.NFT_UP.nftUsd); near(a0 - bal(s, A), want, 'an NFT after the upgrade');
	assert.ok(want < L.RULES.assetFee / 5, 'far below the old 1 DZY');
	const e = explain(s, { from: A.address, type: 'nft.make', data: { blob: id, symbol: 'ART', name: 'x', copies: 1 } });
	assert.ok(e.costUsd >= F.NFT_UP.nftUsd && e.costUsd < F.NFT_UP.nftUsd + 1_000, `the chain says what it costs (${e.costUsd})`);
	const t0 = bal(s, B), before = new Set(Object.keys(s.assets)); await send(s, B, 'asset.create', { symbol: 'TOK', name: 'A token', supply: 100, mintable: false });
	assert.ok(Object.keys(s.assets).some((k) => !before.has(k)), 'the token was made');
	near(t0 - bal(s, B), L.RULES.assetFee, 'a plain token still costs 1 DZY');
});

await test('blocks across the switch replay to the same state on another node', async () => {
	const s0 = await chain(4); let a = structuredClone(s0), b = structuredClone(s0); seal(a); seal(b); const blocks = [];
	const block = async (txs) => { const m = await produceBlock(a, txs, a.time + 1000, V); blocks.push(m.block); a = commit(m.state); b = commit(await verifyBlock(b, JSON.parse(JSON.stringify(m.block)))); assert.equal(a.last, b.last); };
	const tx = async (data, type = 'blob.in', plus = 1) => L.signTx(A.secret, { chain: a.chain, from: A.address, nonce: L.nonceOf(a, A.address) + plus, type, data });
	const one = F.parts(randomBytes(9_000), 'image/webp'), two = F.parts(randomBytes(9_000), 'image/webp');
	await block([await tx({ ...one.open, years: 1 })]);                     // block 2: before
	await block([{ ...(await tx(one.parts[0].data, 'blob.part')), side: one.parts[0].side }]);
	await block([]);                                                         // block 4: the switch
	await block([await tx({ ...two.open, months: 2 })]);                     // block 5: after, by the month
	const end = await replay(s0, blocks); assert.equal(end.last, a.last); assert.equal(end.blobs[two.id].until - end.blobs[two.id].at, F.BLOB.yearMs / 6);
});

console.log(`\n${pass} passed, ${failed} failed`);
if (failed) process.exit(1);
