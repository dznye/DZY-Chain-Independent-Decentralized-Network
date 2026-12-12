// Nodes that restart (as Cloudflare restarts them, and as every deploy does), on a simulated network of four equal makers as
// on dzy-mainnet. A restart forgets everything in memory and keeps only what a node keeps on disk: its final blocks, its notes
// (swarm.ts: the blocks not final yet and the transactions waiting; the blocks it built) and which one-time keys it used.
// Live on 5 Dec 2026, without the saved note, each restart made every node build its next block again on a fresh branch with
// another one-time key, until three of the four had none left for that block and the chain stopped. Run: node node/restart.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from '../src/crypto.ts';
import * as L from '../src/ledger.ts';
import * as H from '../src/heart.ts';
import * as T from '../src/tickets.ts';
import { produceBlock } from '../src/block.ts';
import { QUIET, Swarm } from '../src/swarm.ts';
import { commit, seal } from '../src/layer.ts';
import { sunBlock } from '../src/sun.ts';

let pass = 0, failed = 0;
const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 6).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY);
const K = await Promise.all(Array.from({ length: 6 }, () => newKey())), [V, U, ...MAKERS] = K; let chains = 0;
const clone = (x) => JSON.parse(JSON.stringify(x)), copy = (x) => { const c = clone(x); seal(c); return c; };
const send = async (s, k, type, data = {}, signer) => L.applyTx(s, await L.signTx((signer ?? k).secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data, ...(signer ? { signer: signer.address } : {}) }), s.time, V.address);

/** four makers with equal stakes, all in the draw, backups without repeats (dzy-mainnet's rules from block 2) */
async function network() {
	const n = 'dzy-restart-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2); L.testTurnsFrom(n, 2);
	let s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0);
	const secrets = {};
	for (const k of MAKERS) {
		secrets[k.address] = randomBytes(32).toString('hex'); const book = new T.TicketBook(secrets[k.address], 4096), hand = await newKey();
		await send(s, k, 'node.register', { amount: dzy(1_000), days: 365, root: book.root(0), seed: book.seed, hand: hand.address });
		await send(s, k, 'node.checkin', { seen: [s.height, s.last], url: `https://${k.address.slice(0, 6)}.example` }, hand);
	}
	seal(s); s = commit((await produceBlock(s, [], s.time + 2000, V)).state);
	s.heart.anchors = MAKERS.map((k) => k.address);
	s.validators = MAKERS.map((k) => k.address).sort(); s.crew = { ...(s.crew ?? {}), epoch: Math.floor(s.time / L.RULES.crewEveryMs), seed: s.crew?.seed ?? 'seed', validators: s.validators, powers: Object.fromEntries(MAKERS.map((k) => [k.address, 1000])) };
	return { base: copy(s), secrets };
}

/** `keepNote`: whether a restarted node takes back its saved note (false: the code as it was live) */
function simulate(base, secrets, { seed = 7, keepNote = true } = {}) {
	let x = seed; const rand = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
	const net = { t: base.time, inbox: new Map(), nodes: [], restarts: 0 };
	const boot = async (d) => { // a node starts: from its last final state and what is on its disk, nothing from memory
		const book = new T.TicketBook(secrets[d.me], 4096);
		for (const [k, v] of d.notes) if (k.startsWith('ticket-used:')) book.markUsed(Number(k.slice(12)), JSON.parse(v));
		book.onUse = (i, keys) => d.notes.set('ticket-used:' + i, JSON.stringify(keys)); // written before it signs (node.ts bookReady)
		d.book = book;
		d.swarm = new Swarm(copy(d.finalState), d.io, { address: d.me, book }, { heartbeatMs: 2_000, backupWaitMs: 5_000 });
		if (keepNote) await d.swarm.restore(); else d.notes.delete('swarm-pending');
	};
	for (const k of MAKERS) {
		const d = { me: k.address, stored: [], notes: new Map(), finalState: base };
		d.io = {
			now: () => net.t,
			peers: () => net.nodes.filter((n) => n.me !== d.me).map((n) => n.me),
			send: (peer, msg) => { (net.inbox.get(peer) ?? net.inbox.set(peer, []).get(peer)).push({ at: net.t + 50 + Math.floor(rand() * 1_500), msg: clone(msg), from: d.me }); },
			fetch: async (peer, hash) => { const o = net.nodes.find((q) => q.me === peer); return o ? clone(o.swarm.forks.blockOf(hash) ?? o.stored.find((b) => b.hash === hash) ?? null) : null; },
			storeFinal: (block, state) => { d.stored.push(block); d.finalState = copy(state); },
			noteGet: (k2) => d.notes.get(k2) ?? null, noteSet: (k2, v) => d.notes.set(k2, v),
			report: () => { net.reported = (net.reported ?? 0) + 1; },
		};
		net.nodes.push(d);
	}
	net.start = async () => { for (const d of net.nodes) await boot(d); };
	net.restart = async (d) => { net.restarts++; net.inbox.set(d.me, []); await boot(d); }; // what was on its way to it is lost too
	net.step = async (ms) => {
		const end = net.t + ms;
		while (net.t < end) {
			net.t += 250;
			for (const n of net.nodes) {
				const box = net.inbox.get(n.me) ?? [], due = box.filter((m) => m.at <= net.t); net.inbox.set(n.me, box.filter((m) => m.at > net.t));
				for (const m of due) await n.swarm.receive(m.msg, m.from);
				await n.swarm.tick();
			}
		}
	};
	return net;
}
const finalSigs = (d) => new Set(d.stored.flatMap((b) => b.txs.map((t) => t.sig)));
/** the most one-time keys any node used for any one of its blocks (a node has 16 per block) */
const mostKeys = (net) => Math.max(0, ...net.nodes.flatMap((d) => [...d.notes].filter(([k]) => k.startsWith('ticket-used:')).map(([, v]) => JSON.parse(v).length)));

async function scenario({ seed = 7, keepNote = true, minutes = 20 } = {}) {
	const { base, secrets } = await network(), net = simulate(base, secrets, { seed, keepNote }); await net.start();
	let nonce = L.nonceOf(base, U.address), rnd = seed; const r = () => (rnd = (rnd * 69069 + 1) % 4294967296) / 4294967296;
	const sent = [];
	for (let m = 0; m < minutes; m++) {
		// a payment comes to some node about every 20 s
		for (let i = 0; i < 3; i++) {
			const tx = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: ++nonce, type: 'transfer', data: { asset: 'DZY', to: V.address, amount: dzy(1) } });
			await net.nodes[Math.floor(r() * 4)].swarm.onTx(tx).catch(() => {}); sent.push(tx.sig);
			await net.step(20_000);
			// restarts: one node now and then, and every few minutes all four at once (a deploy)
			if (r() < 0.35) await net.restart(net.nodes[Math.floor(r() * 4)]);
			if (m % 4 === 3 && i === 0) for (const d of net.nodes) await net.restart(d);
		}
	}
	await net.step(120_000); // then quiet: everything should settle
	const all = net.nodes.map(finalSigs), settled = sent.filter((s) => all.every((f) => f.has(s))).length;
	const k = Math.min(...net.nodes.map((d) => d.stored.length)), roots = net.nodes.map((d) => JSON.stringify(d.stored.slice(0, k).map((b) => b.stateRoot)));
	const stuck = net.nodes.filter((d) => /every key of set/.test(d.swarm.stats.error ?? '')).length;
	return { sent: sent.length, settled, agree: roots.every((x) => x === roots[0]), final: k, restarts: net.restarts, mostKeys: mostKeys(net), stuck, reported: net.reported ?? 0 };
}

await test('four makers restarted again and again (one at a time, and all four at once): every payment is final on all four, they agree, and no node runs short of keys', async () => {
	const r = await scenario({});
	assert.equal(r.settled, r.sent, 'not every payment became final on all four: ' + JSON.stringify(r));
	assert.ok(r.agree, 'the nodes stored different final blocks'); assert.equal(r.stuck, 0, 'a node ran out of keys'); assert.equal(r.reported, 0, 'a node made two blocks on one parent');
	assert.ok(r.mostKeys <= 8, 'a node used more than half of its keys for one block: ' + JSON.stringify(r));
	return JSON.stringify(r);
});
await test('the same over 5 different networks (random delays and restarts): it settles, agrees and keeps its keys every time', async () => {
	const out = [];
	for (let seed = 1; seed <= 5; seed++) {
		const r = await scenario({ seed: seed * 7919, minutes: 12 });
		assert.ok(r.settled === r.sent && r.agree && r.stuck === 0 && r.reported === 0 && r.mostKeys <= 8, `seed ${seed}: ${JSON.stringify(r)}`);
		out.push(r.mostKeys);
	}
	return `most one-time keys used for one block, per network: ${out.join(', ')} (of 16)`;
});
await test('for comparison, the code as it was live (no saved note): restarts cost keys much faster', async () => {
	const was = await scenario({ keepNote: false }), now = await scenario({});
	assert.ok(was.mostKeys > now.mostKeys || was.stuck > 0 || was.settled < was.sent, `no difference: was ${JSON.stringify(was)} now ${JSON.stringify(now)}`);
	return `without the note: ${was.mostKeys} keys for one block, ${was.settled}/${was.sent} final, ${was.stuck} stuck; with it: ${now.mostKeys}, ${now.settled}/${now.sent}, ${now.stuck}`;
});
await test('passing on: a quiet one (a check-in, a price) a peer passed on goes no further (the sender reaches every peer); a payment does', async () => {
	const { base, secrets } = await network(), net = simulate(base, secrets); await net.start();
	let sent = 0; for (const d of net.nodes) { const send = d.io.send; d.io.send = (p, m) => { if (m.kind === 'tx') sent++; send(p, m); }; }
	const [a, b] = net.nodes, n0 = L.nonceOf(base, U.address), pay = (n) => L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: n, type: 'transfer', data: { asset: 'DZY', to: V.address, amount: dzy(1) } });
	QUIET.add('transfer'); // (a quiet type for this one: the rule is by type)
	try { const q = await pay(n0 + 1); assert.ok(await a.swarm.onTx(q)); const fromOwner = sent; assert.equal(fromOwner, 3, 'the sender reaches its three peers');
		assert.ok(await b.swarm.onTx(q, a.me)); assert.equal(sent, fromOwner, 'a quiet one passed on again'); } finally { QUIET.delete('transfer'); }
	const before = sent; assert.ok(await b.swarm.onTx(await pay(n0 + 2), a.me)); assert.equal(sent - before, 2, 'a payment goes on to the other two peers');
	return 'sender: 3 messages; a peer passes on 0 for a quiet one, 2 for a payment';
});

console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
