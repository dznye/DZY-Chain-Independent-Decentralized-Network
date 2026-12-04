// The raffle chain, step 2 (RAFFLE-CHAIN.md 0): blocks are signed by the maker node's ticket book (one-time hash keys), not by
// an account key; every block reveals the next link of the node's random chain; the chain's own random value, built from those
// reveals, seeds the raffle instead of Bitcoin. Written as attacks. Run: node tickets.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { produceBlock, verifyBlock, replay, headerOf } from './src/block.ts';
import { commit, seal } from './src/layer.ts';
import { sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 4 }, () => newKey())), [V, A, B] = K; let chains = 0;
const SIZE = 64, secret = () => randomBytes(32).toString('hex'), clone = (x) => JSON.parse(JSON.stringify(x)), copy = (x) => { const c = clone(x); seal(c); return c; };
const fresh = async (raffle = true) => {
	const n = 'dznye-tickets-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); if (raffle) L.testRaffleFrom(n, 2);
	const s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.slice(0, 3).map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0); return s;
};
const send = async (s, k, type, data = {}) => L.applyTx(s, await L.signTx(k.secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data }), s.time, V.address);
/** a chain whose only validator V started its node with `book` */
const started = async (book) => { const s = await fresh(); await send(s, V, 'node.register', { amount: dzy(1_000), days: 365, root: book.root(0), seed: book.seed }); seal(s); return s; };
const next = async (s, book, txs = []) => { const r = await produceBlock(s, txs, s.time + 2000, V, 0, false, book); return { block: r.block, s: commit(r.state) }; };
const whole = (s) => assert.equal(L.holdings(s).DZY, 12e6 * DZY, 'DZY made or lost');

await test('A ticket book: every link hashes to the one above it, up to the top that is registered; tickets differ; two secrets share nothing', () => {
	const b = new T.TicketBook(secret(), SIZE), c = new T.TicketBook(secret(), SIZE);
	assert.equal(b.link(0), b.seed);
	for (let k = 0; k < SIZE; k++) assert.equal(T.linkUp(b.link(k + 1)), b.link(k), `link ${k + 1}`);
	assert.ok(T.revealFits(b.link(1), b.seed)); assert.ok(!T.revealFits(b.link(2), b.seed)); assert.ok(!T.revealFits(c.link(1), b.seed));
	const roots = new Set(Array.from({ length: 8 }, (_, i) => b.root(i))); assert.equal(roots.size, 8);
	assert.notEqual(b.root(0), c.root(0)); assert.notEqual(b.seed, c.seed);
	assert.throws(() => b.root(SIZE), /used up/);
	assert.throws(() => new T.TicketBook('zz'), /64 hex/);
});

await test('A restart from saved checkpoints gives the very same book, at a fraction of the work; checkpoints from another secret or altered ones are ignored', () => {
	const sec = secret(), size = 5000, a = new T.TicketBook(sec, size), saved = a.saved();
	const t0 = Date.now(), b = new T.TicketBook(sec, size, saved), fast = Date.now() - t0;
	assert.equal(b.seed, a.seed); for (const k of [0, 1, 999, 1024, 2500, 4999, 5000]) assert.equal(b.link(k), a.link(k), `link ${k}`);
	assert.equal(b.root(3), a.root(3));
	const other = new T.TicketBook(secret(), size, saved); assert.notEqual(other.seed, a.seed, 'another secret took these checkpoints');
	const bent = saved.slice(); bent[2] = '00'.repeat(32); const c = new T.TicketBook(sec, size, bent.slice(0, 2)); assert.equal(c.seed, a.seed, 'a short list was used');
	assert.equal(new T.TicketBook(sec, size, ['zz']).seed, a.seed);
	return `restart in ${fast} ms`;
});

await test('A node makes 6 blocks signed only by its ticket book; each is checked by a node that holds nothing; the book and random chain move on; nothing is made or lost', async () => {
	const book = new T.TicketBook(secret(), SIZE); let s = await started(book), other = clone(s); seal(other);
	const r0 = s.rnd;
	for (let i = 0; i < 6; i++) {
		const { block, s: after } = await next(s, book);
		assert.equal(block.ticket.reveal, book.link(i + 1)); assert.equal(block.ticket.next, book.root(i + 1));
		other = commit(await verifyBlock(other, clone(block))); assert.equal(other.last, after.last, 'a checking node disagrees');
		s = after;
	}
	assert.equal(s.regs[V.address].n, 6); assert.equal(s.regs[V.address].root, book.root(6)); assert.equal(s.regs[V.address].seed, book.link(6));
	assert.notEqual(s.rnd?.r, r0?.r, 'the reveals did not reach the chain\'s random value');
	whole(s);
	return `ticket signature ${(JSON.stringify((await next(s, book)).block.ticket).length / 1024).toFixed(1)} KB a block`;
});

await test('Forged blocks are refused: no ticket, another book\'s ticket, a changed block after signing, a wrong reveal, a used ticket again', async () => {
	const book = new T.TicketBook(secret(), SIZE), thief = new T.TicketBook(secret(), SIZE); const s = copy(await started(book));
	const { block } = await next(copy(s), book), check = (b) => verifyBlock(copy(s), b);
	await check(clone(block)); // the real one is fine
	{ const b = clone(block); delete b.ticket; await assert.rejects(check(b), /carries its maker's ticket/); }
	{ const b = clone(block); Object.assign(b.ticket, thief.sign(0, headerOf(s.chain, b))); await assert.rejects(check(b), /not signed by its maker's ticket/); }
	{ const b = clone(block); b.time += 1; await assert.rejects(check(b), /not signed by its maker's ticket/); }
	{ const b = clone(block); b.ticket.next = book.root(5); await assert.rejects(check(b), /not signed by its maker's ticket/); }
	{ const b = clone(block); b.ticket.reveal = book.link(2); await assert.rejects(check(b), /reveal is not the next link/); }
	{ const b = clone(block); b.ticket.sig = b.ticket.sig.slice(0, -2) + (b.ticket.sig.endsWith('00') ? '01' : '00'); await assert.rejects(check(b), /not signed by its maker's ticket/); }
	// after block 2 the chain holds ticket 1: block 2's ticket, signed again over a different block 3, is refused
	const s2 = copy(commit(await verifyBlock(copy(s), clone(block))));
	const third = (await next(copy(s2), book)).block, replayed = clone(third); replayed.ticket = { ...replayed.ticket, ...book.sign(0, headerOf(s.chain, replayed)) };
	await verifyBlock(copy(s2), clone(third)); // the honest block 3 is fine
	await assert.rejects(verifyBlock(copy(s2), replayed), /not signed by its maker's ticket/);
});

await test('The switch-over: until anyone starts a node, the old validators carry on without tickets; a started node always needs its ticket; after a move the old book is refused and the new one works', async () => {
	const book = new T.TicketBook(secret(), SIZE), fresh2 = new T.TicketBook(secret(), SIZE);
	const bare = await fresh(); seal(bare);
	const old = await produceBlock(copy(bare), [], bare.time + 2000, V); assert.equal(old.block.ticket, undefined); await verifyBlock(copy(bare), clone(old.block));
	let s = await started(book); s = (await next(s, book)).s; // (a started node's block without its ticket: refused, in the test above)
	const moved = clone(s); await send(moved, V, 'node.move', { root: fresh2.root(0), seed: fresh2.seed }); seal(moved);
	await assert.rejects(produceBlock(copy(moved), [], moved.time + 2000, V, 0, false, book), /not the one the chain holds/);
	const { block } = await next(copy(moved), fresh2); await verifyBlock(copy(moved), clone(block));
	// a stolen old book signs a block anyway: refused
	const forged = clone(block); forged.ticket = { ...forged.ticket, next: book.root(2), reveal: book.link(2) }; Object.assign(forged.ticket, book.sign(1, headerOf(s.chain, forged)));
	await assert.rejects(verifyBlock(copy(moved), forged), /reveal is not the next link|not signed/);
});

await test('Before the raffle chain\'s block, blocks carry no ticket, as now', async () => {
	const s = await fresh(false); seal(s);
	const { block } = await next(copy(s), undefined); assert.equal(block.ticket, undefined);
	await verifyBlock(copy(s), clone(block));
	const b = clone(block); b.ticket = { next: '0'.repeat(64), reveal: '0'.repeat(64), seed: '0'.repeat(64), sig: '' };
	await assert.rejects(verifyBlock(copy(s), b), /from the raffle chain's block on/);
});

await test('The raffle\'s seed comes from inside the chain: Bitcoin changing changes nothing; the draw for a period is fixed two periods ahead', async () => {
	const book = new T.TicketBook(secret(), SIZE); let s = await started(book);
	for (let i = 0; i < 3; i++) s = (await next(s, book)).s;
	const e = Math.floor(s.time / L.RULES.crewEveryMs), seed = H.crewSource(s, e + 1);
	s.sun.btc = { ...(s.sun.btc ?? {}), hash: 'ff'.repeat(32) }; assert.equal(H.crewSource(s, e + 1), seed, 'Bitcoin moved the raffle');
	// more blocks in this same period: the draws for this period and the next do not move
	const now = H.crewSource(s, e); for (let i = 0; i < 3; i++) s = (await next(s, book)).s;
	assert.equal(H.crewSource(s, e), now, 'blocks in a period changed that period\'s draw');
	assert.equal(H.crewSource(s, e + 1), seed, 'blocks in a period changed the next period\'s draw');
	// two periods on, the reveals of this period count
	assert.equal(H.crewSource(s, e + 2), s.rnd.r);
});

await test('The folding: seedFor is the value at the end of period e-2, whatever gaps there are between blocks', () => {
	const ends = {}; let rnd, r0 = 'aa'.repeat(32), x = 1;
	const reveal = () => (x++).toString(16).padStart(64, '0');
	for (const e of [10, 10, 11, 13, 13, 14, 20, 21, 21]) { rnd = T.foldIn(rnd, r0, reveal(), e); ends[e] = rnd.r; }
	const endOf = (e) => { let best = r0; for (const k of Object.keys(ends).map(Number).sort((a, b) => a - b)) if (k <= e) best = ends[k]; return best; };
	for (const e of [21, 22, 23, 30]) assert.equal(T.seedFor(rnd, e), endOf(e - 2), `period ${e}`);
});

await test('A chain of ticket-signed blocks replays from the start on any machine, to the same state', async () => {
	const book = new T.TicketBook(secret(), SIZE); const s0 = await started(book); let s = clone(s0); seal(s); const blocks = [];
	for (let i = 0; i < 5; i++) { const r = await next(s, book, i === 2 ? [await L.signTx(A.secret, { chain: s.chain, from: A.address, nonce: L.nonceOf(s, A.address) + 1, type: 'transfer', data: { asset: 'DZY', to: B.address, amount: dzy(3) } })] : []); blocks.push(r.block); s = r.s; }
	const again = await replay(clone(s0), clone(blocks));
	assert.equal(again.last, s.last); assert.equal(await L.stateRoot(again), await L.stateRoot(s)); whole(again);
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
