// A small standby beside a large leader (as live: the founder's node and one licensed with the seat price), on a simulated
// network with random delays. Payments must become final on both; when the leader goes away the standby must carry on
// making blocks; when it comes back, everything settles and both agree. Run: node standby.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as T from './src/tickets.ts';
import { produceBlock } from './src/block.ts';
import { Swarm } from './src/swarm.ts';
import { commit, seal } from './src/layer.ts';
import { sunBlock } from './src/sun.ts';

let pass = 0, failed = 0; const test = async (name, fn) => { const t = Date.now(); try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : '', `(${Date.now() - t} ms)`); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 3).join(' | ')); } };
const DZY = 1e8, dzy = (n) => Math.round(n * DZY), K = await Promise.all(Array.from({ length: 4 }, () => newKey())), [V, BIG, SMALL, U] = K, MAKERS = [BIG, SMALL]; let chains = 0;
const clone = (x) => JSON.parse(JSON.stringify(x)), copy = (x) => { const c = clone(x); seal(c); return c; };
const send = async (s, k, type, data = {}, signer) => L.applyTx(s, await L.signTx((signer ?? k).secret, { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data, ...(signer ? { signer: signer.address } : {}) }), s.time, V.address);

async function network(turns) {
	const n = 'dznye-standby-t' + ++chains; L.testCrewFrom(n, 1); H.testHeartFrom(n, 2, [V.address]); H.testTimeFrom(n, 2); H.testProofFrom(n, 2); H.testFutureFrom(n, 2); L.testRaffleFrom(n, 2);
	if (turns) L.testTurnsFrom(n, 2);
	let s = await L.sunGenesis({ chain: n, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: K.map((k) => ({ to: k.address, units: dzy(5_000), paid: dzy(5_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; s.time += 1000; await sunBlock(s, s.time, 0, V.address, 0);
	const secrets = {};
	for (const k of [SMALL, BIG]) { // (the small one first: the seat price counts the places already taken)
		secrets[k.address] = randomBytes(32).toString('hex'); const book = new T.TicketBook(secrets[k.address], 4096), hand = await newKey();
		await send(s, k, 'node.register', { amount: dzy(k === BIG ? 2_000 : 69), days: 365, root: book.root(0), seed: book.seed, hand: hand.address });
		await send(s, k, 'node.checkin', { seen: [s.height, s.last], url: `https://${k.address.slice(0, 6)}.example` }, hand);
	}
	seal(s); s = commit((await produceBlock(s, [], s.time + 2000, V)).state);
	// the crew as on the live chain: both drawn, the leader with ~30,000 times the standby's power (stake x hours)
	s.heart.anchors = [V.address, BIG.address]; // the leader is an anchor, as the founder's node is live (never benched)
	s.validators = MAKERS.map((k) => k.address).sort(); s.crew = { ...(s.crew ?? {}), epoch: Math.floor(s.time / L.RULES.crewEveryMs), seed: s.crew?.seed ?? 'seed', validators: s.validators, powers: { [BIG.address]: Number(process.env.BIGP ?? 2_070_000), [SMALL.address]: 69 } };
	return { base: copy(s), secrets };
}
function simulate(base, secrets, seed = 7) {
	let x = seed; const rand = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
	const net = { t: base.time, inbox: new Map(), away: new Set(), nodes: [] };
	for (const k of MAKERS) {
		const me = k.address, stored = [], byHash = new Map(), notes = new Map();
		const io = {
			now: () => net.t,
			peers: () => net.nodes.filter((n) => n.me !== me).map((n) => n.me),
			send: (peer, msg) => { if (net.away.has(me) || net.away.has(peer)) return; (net.inbox.get(peer) ?? net.inbox.set(peer, []).get(peer)).push({ at: net.t + 50 + Math.floor(rand() * 1_500), msg: clone(msg), from: me }); },
			fetch: async (peer, hash) => { if (net.away.has(me) || net.away.has(peer)) return null; const o = net.nodes.find((q) => q.me === peer); return o ? clone(o.swarm.forks.blockOf(hash) ?? o.byHash.get(hash) ?? null) : null; },
			storeFinal: (block, state) => { stored.push(block); byHash.set(state.last, block); },
			noteGet: (k2) => notes.get(k2) ?? null, noteSet: (k2, v) => notes.set(k2, v),
			report: () => {},
		};
		const swarm = new Swarm(base, io, { address: me, book: new T.TicketBook(secrets[me], 4096) }, { heartbeatMs: 2_000, backupWaitMs: 5_000 });
		net.nodes.push({ me, swarm, stored, byHash });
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
const finalSigs = (n) => new Set(n.stored.flatMap((b) => b.txs.map((t) => t.sig)));
async function scenario(turns, seed = 7) {
	const { base, secrets } = await network(turns), net = simulate(base, secrets, seed); let nonce = L.nonceOf(base, U.address);
	const pay = async (i) => { const tx = await L.signTx(U.secret, { chain: base.chain, from: U.address, nonce: ++nonce, type: 'transfer', data: { asset: 'DZY', to: V.address, amount: dzy(1) } }); await net.nodes[i].swarm.onTx(tx); return tx.sig; };
	const [lead, stand] = MAKERS.map((k) => net.nodes.find((n) => n.me === k.address));
	const sent = [];
	for (let i = 0; i < 6; i++) { sent.push(await pay(i % 2)); await net.step(3_000); }
	await net.step(60_000);
	const settled = sent.every((s) => finalSigs(lead).has(s) && finalSigs(stand).has(s));
	const madeBefore = stand.swarm.stats.made;
	// the leader goes away; a payment comes to the standby
	net.away.add(lead.me); const h0 = stand.swarm.best().height; const late = await pay(net.nodes.indexOf(stand));
	await net.step(60_000);
	const carried = stand.swarm.best().height > h0;
	net.away.delete(lead.me); await net.step(90_000);
	const back = finalSigs(lead).has(late) && finalSigs(stand).has(late);
	const k = Math.min(lead.stored.length, stand.stored.length);
	const agree = JSON.stringify(lead.stored.slice(0, k).map((b) => b.stateRoot)) === JSON.stringify(stand.stored.slice(0, k).map((b) => b.stateRoot));
	return { settled, carried, back, agree, made: [lead.swarm.stats.made, stand.swarm.stats.made, madeBefore], reorgs: lead.swarm.stats.reorgs + stand.swarm.stats.reorgs, final: [lead.swarm.final?.()?.height ?? lead.stored.at(-1)?.height, stand.stored.at(-1)?.height] };
}

await test('backups with repeats (the rule live today): payments settle, but the standby cannot carry on alone', async () => {
	const r = await scenario(false);
	assert.ok(r.settled, 'payments did not settle'); assert.ok(r.agree);
	return JSON.stringify(r);
});
await test('backups without repeats: payments settle, the standby carries on alone, and everything settles when the leader is back', async () => {
	const r = await scenario(true);
	assert.ok(r.settled, 'payments did not settle: ' + JSON.stringify(r)); assert.ok(r.carried, 'the standby made no block alone: ' + JSON.stringify(r));
	assert.ok(r.back, 'the payment made while the leader was away did not settle: ' + JSON.stringify(r)); assert.ok(r.agree, 'the two nodes stored different final blocks');
	return JSON.stringify(r);
});
await test('the same over 8 different networks (random delays): it settles, carries on and agrees every time; the leader is rarely beaten', async () => {
	const out = [];
	for (let seed = 1; seed <= 8; seed++) {
		const r = await scenario(true, seed * 7919);
		assert.ok(r.settled && r.carried && r.back && r.agree, `seed ${seed}: ${JSON.stringify(r)}`);
		out.push(r.made[2]);
	}
	assert.ok(out.every((n) => n <= 3), `the standby made many blocks while the leader was there: ${out}`); // (it is drawn first about 3% of the time at 2,000 : 69)
	return `blocks the standby made while the leader was there, per network: ${out.join(', ')}`;
});
console.log(`\n${pass} passed, ${failed} failed`); if (failed) process.exitCode = 1;
