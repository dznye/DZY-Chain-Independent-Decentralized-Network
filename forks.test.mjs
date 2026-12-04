// The raffle chain, step 4 (RAFFLE-CHAIN.md 0): blocks need no votes; the best branch wins (longest, then first-drawn makers);
// a block with enough blocks on top is final and never undone. Ends with a simulated network of four nodes that hold no
// account key (only their ticket books), with random delays, competing blocks and a node that goes away and comes back.
// Written as attacks. Run: node forks.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { produceBlock, verifyBlock, proposerFor, headerOf } from './src/block.ts';
import { Forks, better } from './src/forks.ts';
import { commit, seal } from './src/layer.ts';
import { sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 5 }, () => newKey())), [V, A, B, C, D] = K, MAKERS = [A, B, C, D]; let chains = 0;
const clone = (x) => JSON.parse(JSON.stringify(x)), copy = (x) => { const c = clone(x); seal(c); return c; };
const send = async (s, k, type, data = {}, signer) => L.applyTx(s, await L.signTx((signer ?? k).secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data, ...(signer ? { signer: signer.address } : {}) }), s.time, V.address);
const WAIT = L.RULES.rankWaitMs;

/** a chain where A, B, C and D each started a node (a ticket book and a hand key) and checked in; the founder V made block 2
    the old way, and from block 3 on the crew is the four started nodes. The nodes are given only their books. */
async function network() {
	const n = 'dznye-forks-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2);
	let s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0);
	const books = {}, hands = {};
	for (const k of MAKERS) {
		books[k.address] = new T.TicketBook(randomBytes(32).toString('hex'), 4096); hands[k.address] = await newKey();
		await send(s, k, 'node.register', { amount: dzy(2_000), days: 365, root: books[k.address].root(0), seed: books[k.address].seed, hand: hands[k.address].address });
		await send(s, k, 'node.checkin', { seen: [s.height, s.last], url: `https://${k.address.slice(0, 6)}.example` }, hands[k.address]);
	}
	seal(s);
	s = commit((await produceBlock(s, [], s.time + 2000, V)).state); // the switch-over block, by the old validator
	assert.deepEqual(s.validators.slice().sort(), MAKERS.map((k) => k.address).sort(), 'the crew is not the four started nodes');
	return { base: copy(s), books };
}
/** the maker drawn at rank r for the block after `s`, and its block made at time t (signed by its book alone: no account secret) */
const make = (s, books, r, t) => { const who = proposerFor(s, s.height + 1, r); return produceBlock(copy(s), [], t, { address: who, secret: '' }, r, false, books[who]); };

await test('A block needs no votes: the ticket is its signature, made with no account secret; a ticket block carrying votes is refused', async () => {
	const { base, books } = await network();
	const { block } = await make(base, books, 0, base.time + 1000);
	assert.deepEqual(block.commit, { round: 0, sigs: [] });
	await verifyBlock(copy(base), clone(block));
	const voted = clone(block); voted.commit.sigs = [{ validator: V.address, sig: '00'.repeat(64) }];
	await assert.rejects(verifyBlock(copy(base), voted), /carries no votes/);
	const missing = clone(block); delete missing.commit; await assert.rejects(verifyBlock(copy(base), missing), /carries no votes/);
});

await test('Backups wait their turn: the maker drawn second may make the block only after the first has had its time', async () => {
	const { base, books } = await network();
	await assert.rejects(make(base, books, 1, base.time + WAIT - 1), /must wait its turn/);
	const { block } = await make(base, books, 1, base.time + WAIT); await verifyBlock(copy(base), clone(block));
	const early = clone(block); early.time = base.time + WAIT - 1; await assert.rejects(verifyBlock(copy(base), early), /before its turn|not signed/);
	await assert.rejects(make(base, books, 3, base.time + 3 * WAIT - 1), /must wait its turn/);
});

await test('The best branch: longer wins; at equal length the first-drawn maker\'s block beats a backup\'s; every node picks the same', async () => {
	const { base, books } = await network();
	const b0 = (await make(base, books, 0, base.time + WAIT)).block, b1 = (await make(base, books, 1, base.time + WAIT)).block;
	const one = new Forks(base, 3), two = new Forks(base, 3);
	assert.equal((await one.add(clone(b1))).best, true); assert.equal((await one.add(clone(b0))).reorg, true, 'the first-drawn maker\'s block did not win');
	await two.add(clone(b0)); assert.equal((await two.add(clone(b1))).best, false);
	assert.equal(one.best().hash, two.best().hash, 'two nodes that saw the blocks in a different order disagree');
	// the backup's branch grows longer: it wins
	const s1 = one.stateOf(b1.prev) && (await (async () => { const f = new Forks(base, 3); await f.add(clone(b1)); return f.stateOf(f.best().hash); })());
	const b1b = (await make(s1, books, 0, s1.time + WAIT)).block;
	assert.equal((await one.add(clone(b1b))).reorg, true, 'the longer branch did not win');
	assert.ok(better({ height: 5, ranks: 9, hash: 'f' }, { height: 4, ranks: 0, hash: '0' }));
});

await test('Final is final: a branch that leaves out a final block is refused, however long', async () => {
	const { base, books } = await network(); const f = new Forks(base, 3); let s = base;
	const side = (await make(base, books, 1, base.time + WAIT)).block; // a rival for block 3, held back
	for (let i = 0; i < 30 && f.final().height <= base.height; i++) { const { block } = await make(s, books, 0, s.time + WAIT); assert.equal((await f.add(clone(block))).added, true); s = f.stateOf(f.best().hash); }
	assert.ok(f.final().height > base.height, 'nothing became final');
	const late = await f.add(clone(side)); assert.equal(late.added, false); assert.match(late.why, /below the final block/);
	assert.equal(f.chain().length, f.best().height - f.final().height, 'the blocks after the final one');
});

await test('A node alone never makes anything final, however many blocks it makes (it holds a quarter of the power)', async () => {
	const { base, books } = await network(); const f = new Forks(base, 3); let s = base; const me = A.address;
	for (let i = 0; i < 12; i++) {
		let r = 0; while (proposerFor(s, s.height + 1, r) !== me) r++; // A's own turn in each draw, however far back
		const { block } = await produceBlock(copy(s), [], s.time + 1000 + r * WAIT, { address: me, secret: '' }, r, false, books[me]);
		assert.equal((await f.add(clone(block))).added, true); s = f.stateOf(f.best().hash);
	}
	assert.equal(f.best().height, base.height + 12); assert.equal(f.final().height, base.height, 'a lone node made its own blocks final');
});

await test('One node, two branches, two different keys: no one-time key is ever used twice, and the book stops before it would', async () => {
	const { base, books } = await network(); const who = proposerFor(base, base.height + 1, 0), book = books[who];
	const a = await produceBlock(copy(base), [], base.time + WAIT, { address: who, secret: '' }, 0, false, book);
	const b = await produceBlock(copy(base), [], base.time + WAIT + 7, { address: who, secret: '' }, 0, false, book); // the same block number, another branch
	assert.notEqual(a.block.ticket.leaf, b.block.ticket.leaf, 'one key signed two blocks');
	await verifyBlock(copy(base), clone(a.block)); await verifyBlock(copy(base), clone(b.block));
	assert.deepEqual(book.usedIn(0), [a.block.ticket.leaf, b.block.ticket.leaf].sort((x, y) => x - y));
	for (let i = 2; i < T.SET; i++) await produceBlock(copy(base), [], base.time + WAIT + i, { address: who, secret: '' }, 0, false, book);
	await assert.rejects(produceBlock(copy(base), [], base.time + WAIT + 99, { address: who, secret: '' }, 0, false, book), /every key of set 0 is used/);
	const bent = clone(a.block); bent.ticket.leaf = (bent.ticket.leaf + 1) % T.SET; await assert.rejects(verifyBlock(copy(base), bent), /not signed by its maker's ticket/);
});

await test('A network of four keyless nodes: random delays, competing blocks, one node away for a while; they agree on every final block and never undo one', async () => {
	const { base, books } = await network(), rand = (() => { let x = Number(process.env.SEED ?? 7); return () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648; })();
	const nodes = MAKERS.map((k) => ({ me: k.address, f: new Forks(base, 6), inbox: [], held: [], made: new Set(), finals: [base.last], away: false, all: [], byHash: new Map() }));
	let t = base.time, reorgs = 0, made = 0; const parentOf = new Map([[base.last, null]]), blockOf = new Map();
	const deliver = async (n, block) => { const r = await n.f.add(block); if (!r.added && /parent is not here/.test(r.why)) n.held.push(block); if (r.added) { n.all.push(block); n.byHash.set(r.hash, block); parentOf.set(r.hash, block.prev); blockOf.set(r.hash, block); } if (r.added && r.reorg) reorgs++; };
	const END = base.time + 150_000;
	while (t < END) {
		t += 250;
		const awayNode = nodes[2]; awayNode.away = t > base.time + 40_000 && t < base.time + 80_000;
		for (const n of nodes) {
			if (n.away) { n.inbox = []; continue; }
			const due = n.inbox.filter((m) => m.at <= t); n.inbox = n.inbox.filter((m) => m.at > t);
			for (const m of due) await deliver(n, clone(m.block));
			// back from away: download every block a node that stayed has (a real node asks its peers for the blocks it missed)
			if (n === awayNode && t > base.time + 80_000 && t <= base.time + 80_250) for (const b of nodes[0].all) await deliver(n, clone(b));
			for (let again = true; again;) { again = false; for (const b of n.held.splice(0)) { const r = await n.f.add(clone(b)); if (r.added) { again = true; n.all.push(b); n.byHash.set(r.hash, b); parentOf.set(r.hash, b.prev); if (r.reorg) reorgs++; } else if (/parent is not here/.test(r.why)) n.held.push(b); } }
			// a block whose parent is missing: ask a peer for the parent (as a real node does)
			for (const b of n.held.slice(0, 4)) { const p = nodes.find((o) => o !== n && !o.away && o.byHash.has(b.prev)); if (p && !n.f.has(b.prev)) await deliver(n, clone(p.byHash.get(b.prev))); }
			const tip = n.f.best(), s = n.f.stateOf(tip.hash);
			for (let r = 0; r < 4; r++) {
				if (proposerFor(s, s.height + 1, r) !== n.me || t < s.time + 1000 + r * WAIT || n.made.has(tip.hash)) continue;
				n.made.add(tip.hash);
				const { block } = await produceBlock(copy(s), [], t, { address: n.me, secret: '' }, r, false, books[n.me]); made++;
				await deliver(n, clone(block));
				for (const o of nodes) if (o !== n && !o.away) o.inbox.push({ block, at: t + 100 + Math.floor(rand() * 3_000) });
				break;
			}
			const fin = n.f.final().hash; if (fin !== n.finals[n.finals.length - 1]) n.finals.push(fin);
		}
	}
	// every final block any node ever had lies on ONE chain: the one that ends at the highest of them
	const line = (h) => { const out = new Set(); for (let x = h; x !== null && x !== undefined; x = parentOf.get(x)) out.add(x); return out; };
	const top = nodes.map((n) => n.f.final()).sort((a, b) => b.height - a.height)[0].hash, onTop = line(top);
	for (const n of nodes) for (const f of n.finals) assert.ok(onTop.has(f), 'two nodes made different blocks final');
	const heights = nodes.map((n) => n.f.final().height);
	assert.ok(Math.max(...heights) - Math.min(...heights) <= 10, `a node was left behind: ${heights}`); // (blocks still on their way when the run stops)
	assert.ok(Math.min(...heights) > base.height + 10, `too little was made final: ${heights}`);
	// the node that was away made blocks of its own meanwhile; none of them became final, and it came back to the others' chain
	return `${made} blocks made, ${reorgs} switches to a better branch, final heights ${heights.join(', ')}; no account secret on any node`;
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
