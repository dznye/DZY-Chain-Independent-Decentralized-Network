// The swarm (src/swarm.ts): licensed nodes run the chain together with nobody in charge. Four nodes, each holding only its
// ticket book (no account key), on a simulated network with random delays; payments come in at any node; one node goes away
// for 40 s and catches up by asking peers for the blocks it missed; a cheating node signs two blocks on one parent and the
// others report it. Every node must end with the same final blocks, holding every payment. Run: node swarm.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { produceBlock, proposerFor, blockHash } from './src/block.ts';
import { Swarm } from './src/swarm.ts';
import { commit, seal } from './src/layer.ts';
import { sunBlock, testSleepFrom } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 6).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 6 }, () => newKey())), [V, A, B, C, D, U] = K, MAKERS = [A, B, C, D]; let chains = 0;
const clone = (x) => JSON.parse(JSON.stringify(x)), copy = (x) => { const c = clone(x); seal(c); return c; };
const send = async (s, k, type, data = {}, signer) => L.applyTx(s, await L.signTx((signer ?? k).secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data, ...(signer ? { signer: signer.address } : {}) }), s.time, V.address);

/** A, B, C and D licensed their nodes (book + hand key) and checked in; V made the switch-over block the old way */
async function network({ anchors } = {}) {
	const n = 'dznye-swarm-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, anchors ?? [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2);
	let s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0);
	const secrets = {}, hands = {};
	for (const k of MAKERS) {
		secrets[k.address] = randomBytes(32).toString('hex'); const book = new T.TicketBook(secrets[k.address], 4096), hand = hands[k.address] = await newKey();
		await send(s, k, 'node.register', { amount: dzy(2_000), days: 365, root: book.root(0), seed: book.seed, hand: hand.address });
		if (!anchors) await send(s, k, 'node.checkin', { seen: [s.height, s.last], url: `https://${k.address.slice(0, 6)}.example` }, hand);
	}
	if (anchors) { // an anchor's node is on the books from its start: they all check in a little later, together
		s.time += L.RULES.checkinGapMs;
		for (const k of MAKERS) await send(s, k, 'node.checkin', { seen: [s.height, s.last], url: `https://${k.address.slice(0, 6)}.example` }, hands[k.address]);
	}
	seal(s); s = commit((await produceBlock(s, [], s.time + 2000, V)).state);
	return { base: copy(s), secrets, hands };
}
/** a simulated network: node i reaches the others after a random delay; `away` nodes hear nothing and say nothing */
function simulate(base, secrets, seed = 11) {
	let x = seed; const rand = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
	const net = { t: base.time, inbox: new Map(), away: new Set(), nodes: [] };
	for (const k of MAKERS) {
		const me = k.address, stored = [], byHash = new Map(), notes = new Map(), reports = [];
		const io = {
			now: () => net.t,
			peers: () => net.nodes.filter((n) => n.me !== me).map((n) => n.me),
			send: (peer, msg) => { if (net.away.has(me) || net.away.has(peer)) return; (net.inbox.get(peer) ?? net.inbox.set(peer, []).get(peer)).push({ at: net.t + 50 + Math.floor(rand() * 2_500), msg: clone(msg), from: me }); },
			fetch: async (peer, hash) => { if (net.away.has(me) || net.away.has(peer)) return null; const n = net.nodes.find((o) => o.me === peer); return n ? clone(n.swarm.forks.blockOf(hash) ?? n.byHash.get(hash) ?? null) : null; },
			storeFinal: (block, state) => { stored.push(block); byHash.set(state.last, block); },
			noteGet: (k2) => notes.get(k2) ?? null, noteSet: (k2, v) => notes.set(k2, v),
			report: (a, b) => reports.push([a, b]),
		};
		const swarm = new Swarm(base, io, { address: me, book: new T.TicketBook(secrets[me], 4096) }, { depth: 6, heartbeatMs: 2_000 });
		net.nodes.push({ me, swarm, stored, byHash, reports });
	}
	net.step = async (ms) => {
		const end = net.t + ms;
		while (net.t < end) {
			net.t += 250;
			for (const n of net.nodes) {
				const box = net.inbox.get(n.me) ?? [], due = box.filter((m) => m.at <= net.t); net.inbox.set(n.me, box.filter((m) => m.at > net.t));
				if (net.away.has(n.me)) continue;
				for (const m of due) await n.swarm.receive(m.msg, m.from);
				await n.swarm.tick();
			}
		}
	};
	return net;
}

await test('Four keyless nodes run the chain together: payments sent to any node end up final on every node, in the same blocks', async () => {
	const { base, secrets } = await network(), net = simulate(base, secrets);
	let nonce = L.nonceOf(base, U.address); const sent = [];
	for (let i = 0; i < 20; i++) {
		const tx = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: ++nonce, type: 'transfer', data: { asset: 'DZY', to: MAKERS[i % 4].address, amount: dzy(1) } });
		await net.nodes[i % 4].swarm.onTx(tx); sent.push(tx.sig);
		await net.step(3_000);
	}
	await net.step(40_000); // let everything settle
	const lines = net.nodes.map((n) => n.stored.map((b) => b.height + ':' + b.stateRoot));
	const k = Math.min(...lines.map((l) => l.length)); assert.ok(k > 10, `too little became final: ${lines.map((l) => l.length)}`);
	for (const l of lines) assert.deepEqual(l.slice(0, k), lines[0].slice(0, k), 'two nodes stored different final blocks');
	const finalTxs = new Set(net.nodes[0].stored.flatMap((b) => b.txs.map((t) => t.sig)));
	for (const s of sent) assert.ok(finalTxs.has(s), 'a payment never became final');
	for (const n of net.nodes) for (const b of n.stored) { assert.ok(b.ticket, 'a final block has no ticket'); assert.deepEqual(b.commit.sigs, [], 'a block carries an account signature'); }
	const made = net.nodes.map((n) => n.swarm.stats.made);
	return `20 payments final on all 4 nodes; ${k} final blocks; blocks made by each node: ${made.join(', ')}; switches to a better branch: ${net.nodes.reduce((a, n) => a + n.swarm.stats.reorgs, 0)}`;
});

await test('A node that was away catches up by asking its peers for the blocks it missed, and agrees again', async () => {
	const { base, secrets } = await network(), net = simulate(base, secrets, 29); let nonce = L.nonceOf(base, U.address);
	const pay = async (i) => net.nodes[i].swarm.onTx(await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: ++nonce, type: 'transfer', data: { asset: 'DZY', to: B.address, amount: dzy(1) } }));
	await pay(0); await net.step(10_000);
	net.away.add(net.nodes[3].me);
	for (let i = 0; i < 5; i++) { await pay(i % 3); await net.step(6_000); }
	net.away.delete(net.nodes[3].me);
	for (let i = 0; i < 3; i++) { await pay(i % 3); await net.step(5_000); }
	await net.step(30_000);
	const back = net.nodes[3], ref = net.nodes[0];
	const k = Math.min(back.stored.length, ref.stored.length); assert.ok(k > 5, `the returning node finalised too little: ${back.stored.length}`);
	assert.deepEqual(back.stored.slice(0, k).map((b) => b.stateRoot), ref.stored.slice(0, k).map((b) => b.stateRoot));
	assert.equal(back.swarm.best().height >= ref.swarm.best().height - 2, true, 'the returning node is still behind');
	return `back at height ${back.swarm.best().height}, the others at ${ref.swarm.best().height}`;
});

await test('A node that signs two blocks on one parent is caught: the others report it (ticket.evidence then takes its stake)', async () => {
	const { base, secrets } = await network(), net = simulate(base, secrets, 41);
	await net.step(4_000);
	const s = net.nodes[1].swarm.stateNow(), who = proposerFor(s, s.height + 1, 0), cheat = net.nodes.find((n) => n.me === who), book = new T.TicketBook(secrets[who], 4096);
	const one = (await produceBlock(copy(s), [], s.time + 3_000, { address: who, secret: '' }, 0, false, book)).block;
	const two = (await produceBlock(copy(s), [], s.time + 3_100, { address: who, secret: '' }, 0, false, book)).block;
	assert.notEqual(await blockHash(base.chain, one), await blockHash(base.chain, two));
	for (const n of net.nodes) if (n !== cheat) { await n.swarm.onBlock(clone(one)); await n.swarm.onBlock(clone(two)); }
	const reports = net.nodes.filter((n) => n !== cheat).reduce((a, n) => a + n.reports.length, 0);
	assert.ok(reports >= 3, `only ${reports} nodes reported the double block`);
	const [a, b] = net.nodes.find((n) => n !== cheat).reports[0], head = (x) => { const { txs, commit: _c, ...h } = clone(x); return h; };
	const st = copy(s); await L.applyTx(st, await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: L.nonceOf(st, U.address) + 1, type: 'ticket.evidence', data: { a: head(a), b: head(b) } }), st.time, V.address);
	assert.equal(st.stakes[who].tomb, true, 'the report did not take the cheater\'s stake');
	return 'every honest node reported it; the proof is accepted by the rules';
});

await test('A waiting transaction that can never apply (a duty two nodes both posted) is dropped, and does not block later ones from the same sender', async () => {
	const { base, secrets } = await network(), net = simulate(base, secrets, 53), n = net.nodes[0].swarm; let nonce = L.nonceOf(base, U.address);
	await net.step(5_000);
	const s = n.stateNow(), bad = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: L.nonceOf(s, U.address) + 1, type: 'transfer', data: { asset: 'DZY', to: A.address, amount: dzy(50_000) } });
	n.pool.set(bad.from + ':' + bad.nonce, bad); // a waiting transaction that can never apply (as if taken when it still could)
	const later = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: bad.nonce + 1, type: 'transfer', data: { asset: 'DZY', to: A.address, amount: dzy(1) } });
	await assert.rejects(() => n.onTx(later), /stuck|nonce|enough/);
	assert.equal(n.pool.has(bad.from + ':' + bad.nonce), false, 'the stuck transaction is still waiting');
	const again = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: bad.nonce, type: 'transfer', data: { asset: 'DZY', to: A.address, amount: dzy(1) } });
	assert.ok(await n.onTx(again), 'the sender cannot send after the stuck one was dropped');
	return 'the stuck transaction was dropped; the next one from the sender is accepted';
});

await test('A resting chain makes a block every 5 minutes; node check-ins ride in those blocks instead of setting off quick ones; a payment still becomes final in seconds', async () => {
	const { base, secrets, hands } = await network(); testSleepFrom(base.chain, 2);
	const net = simulate(base, secrets, 67), made = () => net.nodes.reduce((a, n) => a + n.swarm.stats.made, 0);
	await net.step(20 * 60_000);
	const rest = made(); assert.ok(rest >= 3 && rest <= 5, `${rest} blocks in 20 resting minutes`);
	for (const k of MAKERS) {
		const s = net.nodes[0].swarm.stateNow();
		await net.nodes[0].swarm.onTx(await L.signTx(hands[k.address].secret, { chain: base.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type: 'node.checkin', data: { seen: [s.height, s.last], url: `https://${k.address.slice(0, 6)}.example` }, signer: hands[k.address].address }));
	}
	assert.equal(net.nodes[0].swarm.busy(), false, 'a check-in made the node busy');
	const m0 = made(); await net.step(10 * 60_000);
	const withCheckins = made() - m0; assert.ok(withCheckins <= 3, `${withCheckins} blocks in 10 minutes with 4 check-ins`);
	const types = new Set(net.nodes[0].swarm.forks.chain().concat(net.nodes[0].stored).flatMap((b) => b.txs.map((t) => t.type)));
	assert.ok(types.has('node.checkin'), 'the check-ins never went into a block');
	const pay = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: L.nonceOf(net.nodes[1].swarm.stateNow(), U.address) + 1, type: 'transfer', data: { asset: 'DZY', to: A.address, amount: dzy(1) } });
	await net.nodes[1].swarm.onTx(pay); const t0 = net.t;
	while (!net.nodes.every((n) => n.stored.some((b) => b.txs.some((t) => t.sig === pay.sig))) && net.t - t0 < 120_000) await net.step(1_000);
	const secs = (net.t - t0) / 1000; assert.ok(secs < 60, `the payment took ${secs} s to be final everywhere`);
	return `${rest} blocks in 20 resting minutes; ${withCheckins} in 10 minutes with 4 check-ins; a payment final on all 4 nodes in ${secs} s`;
});

await test('Each of the four nodes in turn is cut off while payments come in: the other three keep every payment settling; the one back checks in and is in the draw again within minutes; all agree after', async () => {
	const { base, secrets, hands } = await network({ anchors: MAKERS.map((k) => k.address) }); L.testTurnsFrom(base.chain, 2); testSleepFrom(base.chain, 2); L.testReturnFrom(base.chain, 2); // as on dzy-mainnet: the four owners are the anchors
	const net = simulate(base, secrets, 79); let nonce = L.nonceOf(base, U.address); const sent = [];
	const pay = async (i) => { const tx = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: ++nonce, type: 'transfer', data: { asset: 'DZY', to: B.address, amount: dzy(1) } }); await net.nodes[i].swarm.onTx(tx); sent.push(tx.sig); };
	const finalOn = (n) => new Set(n.stored.flatMap((b) => b.txs.map((t) => t.sig)));
	// what node.ts checkIn does: a running node checks in a few times an hour, and at once when its bench is over
	const lastCheck = new Map();
	const checkins = async () => {
		for (const n of net.nodes) {
			if (net.away.has(n.me) || net.t - (lastCheck.get(n.me) ?? 0) < 60_000) continue;
			const s = n.swarm.best(), back = L.benchOver(s, n.me, s.time), seen = s.nodes?.[n.me];
			if (!(L.isCandidate(s, n.me) || back) || (seen && s.time - seen.at < (back ? L.RULES.checkinGapMs : L.RULES.checkinWindowMs / 3))) continue;
			lastCheck.set(n.me, net.t);
			const tx = await L.signTx(hands[n.me].secret, { chain: base.chain, from: n.me, nonce: L.nonceOf(n.swarm.stateNow(), n.me) + 1, type: 'node.checkin', data: { seen: [s.height, s.last], url: `https://${n.me.slice(0, 6)}.example` }, signer: hands[n.me].address });
			await n.swarm.onTx(tx).catch(() => {});
		}
	};
	const run = async (ms) => { const end = net.t + ms; while (net.t < end) { await checkins(); await net.step(5_000); } };
	const slow = [], returned = [];
	for (let off = 0; off < 4; off++) {
		net.away.add(net.nodes[off].me);
		for (let k = 0; k < 4; k++) {
			const at = (off + 1 + (k % 3)) % 4; await pay(at); const sig = sent[sent.length - 1], t0 = net.t;
			while (!net.nodes.filter((n) => !net.away.has(n.me)).every((n) => finalOn(n).has(sig)) && net.t - t0 < 90_000) { await checkins(); await net.step(1_000); }
			slow.push((net.t - t0) / 1000);
			assert.ok(net.t - t0 < 90_000, `with node ${off} cut off, a payment was not final on the other three within 90 s`);
		}
		await run(60_000);
		net.away.delete(net.nodes[off].me);
		// back: in the draw again (its bench over, its check-in in a block) before the next node goes
		// (and caught up: on a resting chain it hears of the next block within 5 minutes and fetches what it missed)
		const me = net.nodes[off], top = () => Math.max(...net.nodes.map((n) => n.swarm.forks.final().height));
		const t0 = net.t, inDraw = () => me.swarm.best().height >= top() && net.nodes.every((n) => n.swarm.best().validators.includes(me.me) && !n.swarm.best().stakes[me.me].jailed);
		while (!inDraw() && net.t - t0 < 30 * 60_000) await run(10_000);
		assert.ok(inDraw(), `node ${off} was not back in the draw 30 minutes after it returned`);
		returned.push(Math.round((net.t - t0) / 60_000));
	}
	await run(12 * 60_000);
	const lines = net.nodes.map((n) => n.stored.map((b) => b.stateRoot)), k = Math.min(...lines.map((l) => l.length));
	for (const l of lines) assert.deepEqual(l.slice(0, k), lines[0].slice(0, k), 'two nodes stored different final blocks');
	for (const n of net.nodes) for (const s of sent) assert.ok(finalOn(n).has(s), 'a node is missing a final payment');
	return `16 payments, each final on the three running nodes in ${Math.min(...slow)}-${Math.max(...slow)} s; back in the draw after ${returned.join(', ')} min; all 4 agree on ${k} final blocks`;
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
