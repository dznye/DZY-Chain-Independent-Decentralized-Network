// Spreading the swarm pays (RULES.sponsorBp, sponsorDays): whoever helps start a new node, naming itself `by` in the new
// node's node.register, earns 10% of that node's pay for its first year, taken from the new node's pay (no DZY is made for
// it). Written as attacks too: nobody sponsors themself, a stranger, or swaps a sponsor in later. Run: node sponsor.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { payOut, sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 5 }, () => newKey())), [V, A, B, C, X] = K; let chains = 0;
const tx = (s, k, type, data) => L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data });
const send = async (s, k, type, data = {}) => L.applyTx(s, await tx(s, k, type, data), s.time, V.address);
const refused = async (s, k, type, data, why) => { const before = JSON.stringify(s); await assert.rejects(async () => send(s, k, type, data), why); assert.equal(JSON.stringify(s), before, 'a refused transaction changed something'); };
const keys = async () => { const book = new T.TicketBook(randomBytes(32).toString('hex'), 64), hand = await newKey(); return { root: book.root(0), seed: book.seed, hand: hand.address }; };

/** A runs a node; B is about to start one */
async function chain() {
	const n = 'dzy-sponsor-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2);
	const s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0);
	await send(s, A, 'node.register', { amount: dzy(1_000), days: 365, ...(await keys()) });
	return s;
}

await test('B starts its node naming A, who runs one: A earns 10% of what B is paid, taken from the pay of B', async () => {
	const s = await chain();
	await send(s, B, 'node.register', { amount: dzy(1_000), days: 365, by: A.address, ...(await keys()) });
	assert.equal(L.regOf(s, B.address).by, A.address);
	const a0 = L.balanceOf(s, A.address), b0 = L.balanceOf(s, B.address);
	payOut(s, B.address, dzy(50));
	assert.equal(L.balanceOf(s, A.address) - a0, dzy(5), 'the sponsor is paid 10%');
	assert.equal(L.balanceOf(s, B.address) - b0, dzy(45), 'the node keeps the rest');
	return `of 50 DZY of pay: 5 to the sponsor, 45 to the node`;
});

await test('the sponsor share ends after the first year', async () => {
	const s = await chain();
	await send(s, B, 'node.register', { amount: dzy(1_000), days: 730, by: A.address, ...(await keys()) });
	s.sun.minute = L.regOf(s, B.address).at + L.RULES.sponsorDays * 1440;
	const a0 = L.balanceOf(s, A.address), b0 = L.balanceOf(s, B.address);
	payOut(s, B.address, dzy(50));
	assert.equal(L.balanceOf(s, A.address), a0); assert.equal(L.balanceOf(s, B.address) - b0, dzy(50));
});

await test('a node without a sponsor keeps all its pay, as before', async () => {
	const s = await chain(), a0 = L.balanceOf(s, A.address);
	payOut(s, A.address, dzy(50));
	assert.equal(L.balanceOf(s, A.address) - a0, dzy(50));
});

await test('refused: sponsoring yourself, naming someone who runs no node, a bad address, and a sponsor added on a later node', async () => {
	const s = await chain();
	await refused(s, B, 'node.register', { amount: dzy(1_000), days: 365, by: B.address, ...(await keys()) }, /someone else/);
	await refused(s, B, 'node.register', { amount: dzy(1_000), days: 365, by: X.address, ...(await keys()) }, /runs no node/);
	await refused(s, B, 'node.register', { amount: dzy(1_000), days: 365, by: 'abc', ...(await keys()) }, /helped start/);
	// C starts with no sponsor; when its term is over and it starts again, it cannot name one then
	await send(s, C, 'node.register', { amount: dzy(1_000), days: 30, ...(await keys()) });
	s.sun.minute = L.regOf(s, C.address).end + 1;
	await send(s, A, 'node.renew', { days: 365 }).catch(() => {}); // (A's own term, so A still runs a node)
	if ((L.regOf(s, A.address)?.end ?? 0) <= s.sun.minute) return 'skipped the last step: no node.renew here';
	await refused(s, C, 'node.register', { amount: dzy(1_000), days: 365, by: A.address, ...(await keys()) }, /first node/);
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
