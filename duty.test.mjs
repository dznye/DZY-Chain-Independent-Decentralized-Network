// The raffle chain, step 5 (RAFFLE-CHAIN.md 0): a node's hand key does its duties and nothing else, free of fees; a node that
// signs two different blocks on the same parent loses its stake. Written as attacks. Run: node duty.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { produceBlock, proposerFor } from './src/block.ts';
import { commit, seal } from './src/layer.ts';
import { sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 4 }, () => newKey())), [V, A, B, R] = K; let chains = 0;
const clone = (x) => JSON.parse(JSON.stringify(x)), copy = (x) => { const c = clone(x); seal(c); return c; };
const tx = (s, k, type, data, signer, extra = {}) => L.signTx((signer ?? k).secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data, ...(signer ? { signer: signer.address } : {}), ...extra });
const send = async (s, k, type, data = {}, signer, extra) => L.applyTx(s, await tx(s, k, type, data, signer, extra), s.time, V.address);
const refused = async (s, k, type, data, why, signer, extra) => { const before = JSON.stringify(s); await assert.rejects(async () => send(s, k, type, data, signer, extra), why); assert.equal(JSON.stringify(s), before, 'a refused transaction changed something'); };
const whole = (s) => assert.equal(L.holdings(s).DZY, 12e6 * DZY, 'DZY made or lost');

/** A started its node (book + hand) and checked in; V made the switch-over block; from block 3 A is the only maker */
async function chain() {
	const n = 'dznye-duty-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2);
	let s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0);
	const book = new T.TicketBook(randomBytes(32).toString('hex'), 256), hand = await newKey();
	await send(s, A, 'node.register', { amount: dzy(2_000), days: 365, root: book.root(0), seed: book.seed, hand: hand.address });
	await send(s, A, 'node.checkin', { seen: [s.height, s.last], url: 'https://a.example' }, hand);
	seal(s); s = commit((await produceBlock(s, [], s.time + 2000, V)).state);
	assert.deepEqual(s.validators, [A.address]);
	return { s, book, hand };
}

await test('The hand key posts prices, free; it cannot send, tip, pay for others, unstake, list a vault or start a node', async () => {
	const { s, hand } = await chain(), b0 = L.balanceOf(s, A.address);
	assert.ok(L.NODE_DUTIES.has('x.price') && !L.NODE_DUTIES.has('transfer') && !L.NODE_DUTIES.has('x.vault'));
	assert.equal(L.feeFor(s, { from: A.address, type: 'x.price', data: { p: {} } }), 0, 'a maker\'s prices are not free');
	await refused(s, A, 'transfer', { asset: 'DZY', to: B.address, amount: 1 }, /hand key only checks in and does its duties/, hand);
	await refused(s, A, 'stake.unbond', { amount: 1 }, /hand key only/, hand);
	await refused(s, A, 'x.vault', { net: 'base', address: '0x' + '11'.repeat(20) }, /hand key only/, hand);
	await refused(s, A, 'node.register', { amount: 1, days: 30, root: 'ab'.repeat(32), seed: 'cd'.repeat(32) }, /hand key only/, hand);
	await refused(s, A, 'node.checkin', { seen: [s.height, s.last] }, /hand key only/, hand, { tip: 5 });
	await refused(s, A, 'node.checkin', { seen: [s.height, s.last] }, /hand key only|payer/, hand, { payer: B.address });
	assert.equal(L.balanceOf(s, A.address), b0); whole(s);
});

await test('Two different blocks on one parent by one node: anyone proves it, the node loses its stake and is barred; the reporter is paid', async () => {
	const { s, book } = await chain(), maker = proposerFor(s, s.height + 1, 0);
	assert.equal(maker, A.address);
	const one = (await produceBlock(copy(s), [], s.time + 2000, { address: A.address, secret: '' }, 0, false, book)).block;
	const two = (await produceBlock(copy(s), [], s.time + 2500, { address: A.address, secret: '' }, 0, false, book)).block;
	const head = (b) => { const { txs, commit: _c, ...h } = clone(b); return h; };
	const bond0 = s.stakes[A.address].bond, r0 = L.balanceOf(s, R.address);
	await refused(s, R, 'ticket.evidence', { a: head(one), b: head(one) }, /the same block/);
	await refused(s, A, 'ticket.evidence', { a: head(one), b: head(two) }, /report yourself/);
	const forged = head(two); forged.time += 1; // changed after signing: not the node's signature any more
	await refused(s, R, 'ticket.evidence', { a: head(one), b: forged }, /not both signed by one ticket set/);
	await send(s, R, 'ticket.evidence', { a: head(one), b: head(two) });
	assert.equal(s.stakes[A.address].tomb, true, 'the cheater is not barred');
	assert.ok(s.stakes[A.address].bond < bond0, 'nothing was taken'); assert.ok(L.balanceOf(s, R.address) > r0, 'the reporter was not paid');
	assert.equal(L.regLive(s, A.address), false, 'the cheater is still in the raffle');
	await refused(s, B, 'ticket.evidence', { a: head(one), b: head(two) }, /already been punished/);
	whole(s);
	return `${((bond0 - s.stakes[A.address].bond) / DZY).toLocaleString()} DZY taken`;
});

await test('Not cheating: blocks on different parents (an honest node on two branches) cannot be used against it', async () => {
	const { s, book } = await chain();
	const first = await produceBlock(copy(s), [], s.time + 2000, { address: A.address, secret: '' }, 0, false, book);
	const next = commit(first.state); seal(next);
	const later = (await produceBlock(copy(next), [], next.time + 2000, { address: A.address, secret: '' }, 0, false, book)).block;
	const head = (b) => { const { txs, commit: _c, ...h } = clone(b); return h; };
	await refused(s, R, 'ticket.evidence', { a: head(first.block), b: head(later) }, /not by one node on the same block/);
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
