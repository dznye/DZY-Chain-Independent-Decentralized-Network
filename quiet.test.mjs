// Several validators on a quiet chain that sleeps when idle, on a simulated clock and network (node.ts: beat, the quiet
// loops, checkTwin): a block every few quiet minutes with nobody acting; the turn passes on when a validator is away;
// lost messages and a restart do not stall or fork it; far less talk while quiet; and a second copy of a validator's key
// makes the node stand down. Run: node quiet.test.mjs
import assert from 'node:assert/strict';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import { signVote } from './src/block.ts';
import { NodeCore } from './src/node.ts';

let pass = 0, failed = 0;
const test = async (name, fn) => { try { const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const MIN = 60_000, T0 = 1_800_000_000_000, V = await Promise.all([0, 0, 0, 0].map(() => newKey()));
const realNow = Date.now, pause = () => new Promise((r) => setTimeout(r, 1));
let chains = 0;

/** four validators, a clock that jumps from one due thing to the next, and a network that can lose or refuse */
async function world({ lose = 0 } = {}) {
	const chain = `dznye-quiet-t${++chains}`; L.testSleepFrom(chain, 1);
	const sun = { chain, time: T0, validators: V.map((k) => k.address), seedWait: 60, sales: V.map((k) => ({ to: k.address, units: 500_000_000_000, paid: 5_000_000_000, proof: 't' })) };
	const w = { chain, now: T0 + 1_000, due: [], down: new Set(), posts: 0, reads: 0, nodes: [], seed: 7 };
	Date.now = () => w.now;
	const random = () => (w.seed = (w.seed * 16807) % 2147483647) / 2147483647;
	const at = (ms, i, run) => w.due.push({ at: w.now + ms, i, run, life: w.nodes[i]?.life ?? 0 });
	const call = async (j, method, path, body) => { const u = new URL(path, 'http://x'); return w.nodes[j].core.handle({ method, path: u.pathname, query: u.searchParams, body: body ? JSON.stringify(body) : '', auth: '', ip: 'local' }); };
	const net = (i) => ({
		peers: [0, 1, 2, 3].filter((j) => j !== i).map(String),
		post(p, path, body) { w.posts++; const j = Number(p); if (w.down.has(i) || w.down.has(j) || random() < lose) return; at(20, j, () => call(j, 'POST', path, body)); },
		async get(p, path) { w.reads++; const j = Number(p); if (w.down.has(i) || w.down.has(j)) throw new Error('away'); return (await call(j, 'GET', path)).body; },
		timer(ms, run) { at(ms, i, run); }
	});
	w.start = async (i) => {
		const n = w.nodes[i] ?? (w.nodes[i] = { kept: new Map(), notes: new Map(), queue: new Map(), seq: 0, state: null, life: 0 });
		const store = { loadState: () => (n.state ? structuredClone(n.state) : null), commit: (b, s) => { n.kept.set(b.height, structuredClone(b)); n.state = structuredClone(s); }, queueAdd: (tx) => n.queue.set(++n.seq, tx), queueList: () => [...n.queue].map(([seq, tx]) => ({ seq, tx })), queueDrop: (s) => n.queue.delete(s), block: (h) => n.kept.get(h) ?? null, blocks: (from, limit) => [...n.kept.values()].filter((b) => b.height >= from).slice(0, limit), noteGet: (k) => n.notes.get(k) ?? null, noteSet: (k, v) => n.notes.set(k, v) };
		n.core = new NodeCore({ sun, chain, validators: sun.validators, validator: V[i] }, store, async () => {}, net(i));
		await n.core.start(); assert.ok(!n.core.broken, n.core.broken);
	};
	w.restart = async (i) => { w.nodes[i].core.stop(); w.nodes[i].life++; await w.start(i); };
	const settle = async () => { for (let r = 0; r < 3; r++) { for (const n of w.nodes) await n.core.one(async () => {}); await pause(); } };
	/** let this much time pass */
	w.run = async (ms) => {
		const end = w.now + ms;
		for (;;) {
			let k = -1; for (let i = 0; i < w.due.length; i++) if (k < 0 || w.due[i].at < w.due[k].at) k = i;
			if (k < 0 || w.due[k].at > end) break;
			const [e] = w.due.splice(k, 1); w.now = Math.max(w.now, e.at);
			if (e.life !== w.nodes[e.i].life) continue; // a timer of a node since restarted
			const before = w.posts; await e.run(); if (w.posts !== before || w.due.length > 40) await settle(); else await w.nodes[e.i].core.one(async () => {});
		}
		w.now = end; await settle();
	};
	w.height = (i) => w.nodes[i].core.state.height;
	w.minute = (i) => w.nodes[i].core.state.sun.minute;
	/** the same block at every height both hold */
	w.noFork = () => { for (const a of w.nodes) for (const b of w.nodes) for (const [h, x] of a.kept) { const y = b.kept.get(h); if (y) assert.equal(x.stateRoot + x.time, y.stateRoot + y.time, `two different blocks ${h}`); } };
	w.send = async (i, to) => { const k = V[i], tx = await L.signTx(k.secret, { chain, from: k.address, nonce: (await call(i, 'GET', '/account/' + k.address)).body.nextNonce, type: 'transfer', data: { asset: 'DZY', to: V[to].address, amount: 1000 } }); assert.equal((await call(i, 'POST', '/tx', { tx })).status, 200); };
	for (let i = 0; i < 4; i++) await w.start(i);
	return w;
}
const done = (w) => { for (const n of w.nodes) n.core.stop(); Date.now = realNow; };

await test('nobody acts: a block about every five minutes, the Sun on time, and little talk', async () => {
	const w = await world(); await w.run(21 * MIN); w.noFork();
	const h = w.height(0), reads = w.reads;
	assert.ok(h >= 3 && h <= 6, `${h} blocks in 21 minutes`);
	assert.ok(w.minute(0) >= 19, `the Sun at minute ${w.minute(0)}`);
	const perHour = Math.round((reads / 4) * (60 / 21));
	assert.ok(perHour < 400, `${perHour} reads an hour from each`);
	done(w); return `${h} blocks, Sun minute ${w.minute(0)}, ${perHour} reads an hour from each (was about 5,400)`;
});

await test('a payment is still taken at once', async () => {
	const w = await world(); await w.run(2_000); await w.send(0, 1); await w.run(8_000); w.noFork();
	for (let i = 0; i < 4; i++) assert.equal(w.height(i), 1, `node ${i}`);
	done(w);
});

await test('one validator away: the turn passes on and the chain keeps its time; back again, it catches up', async () => {
	const w = await world(); await w.run(1_000); w.down.add(2); await w.run(31 * MIN); w.noFork();
	assert.ok(w.height(0) >= 4, `${w.height(0)} blocks`); assert.ok(w.minute(0) >= 27, `minute ${w.minute(0)}`);
	w.down.delete(2); await w.run(3 * MIN); assert.ok(w.height(2) >= w.height(0) - 1, `back at ${w.height(2)} of ${w.height(0)}`); w.noFork();
	done(w);
});

await test('two away: the chain waits without splitting and talks little; it goes on when one returns', async () => {
	const w = await world(); await w.run(11 * MIN); w.down.add(2); w.down.add(3); const h = w.height(0);
	await w.run(10 * MIN); const posts = w.posts; await w.run(10 * MIN);
	assert.equal(w.height(0), h, 'moved with half the say away'); w.noFork();
	const perHour = (w.posts - posts) * 6 / 2;
	w.down.delete(2); await w.run(8 * MIN); assert.ok(w.height(0) > h, 'did not go on'); w.noFork();
	done(w); return `while stuck, about ${Math.round(perHour)} messages an hour from each of the two`;
});

await test('a third of all messages lost: still no fork, still moving', async () => {
	const w = await world({ lose: 0.33 }); await w.run(2_000); await w.send(1, 2); await w.run(21 * MIN); w.noFork();
	const best = Math.max(...[0, 1, 2, 3].map(w.height)); assert.ok(best >= 3, `${best} blocks`);
	done(w); return `${best} blocks`;
});

await test('a restart in the middle: it remembers its votes, is not mistaken for a copy of itself, and goes on', async () => {
	const w = await world(); await w.run(2_000); await w.send(0, 1); await w.run(30); await w.restart(1); await w.restart(3); await w.run(12 * MIN); w.noFork();
	for (const i of [1, 3]) assert.equal(w.nodes[i].core.alert, '', w.nodes[i].core.alert);
	assert.ok(w.height(1) >= 2 && w.height(1) >= w.height(0) - 1);
	done(w);
});

await test('a vote signed with our own key that we never cast: the node stands down; a stranger\'s claim does nothing', async () => {
	const w = await world(); await w.run(2_000);
	const vote = async (signer) => ({ kind: 'vote', type: 'prevote', height: w.height(0) + 1, round: 0, block: 'b'.repeat(64), from: V[0].address, sig: await signVote(w.chain, 'prevote', w.height(0) + 1, 0, 'b'.repeat(64), signer) });
	const tell = async (msg) => { await w.nodes[0].core.handle({ method: 'POST', path: '/consensus', query: new URLSearchParams(), body: JSON.stringify({ msg }), auth: '', ip: 'local' }); await w.nodes[0].core.one(async () => {}); await pause(); };
	await tell(await vote(V[1])); assert.equal(w.nodes[0].core.alert, '', 'a forged claim was believed');
	await tell(await vote(V[0])); assert.match(w.nodes[0].core.alert, /Another copy of this validator's key/);
	const at = w.height(1); await w.run(16 * MIN); w.noFork();
	assert.ok(w.height(1) > at, 'the other three go on'); assert.ok(w.height(0) >= w.height(1) - 1, 'it still takes their blocks');
	assert.ok(![...w.nodes[1].kept.values()].some((b) => b.height > at && b.commit.sigs.some((s) => s.validator === V[0].address)), 'it voted after standing down');
	done(w);
});

console.log(`\n${pass} quiet validator tests passed${failed ? `, ${failed} FAILED` : ''}`); if (failed) process.exit(1);
process.exit(0);
