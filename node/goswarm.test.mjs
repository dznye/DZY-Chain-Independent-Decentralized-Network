// The live chain's move into the swarm, rehearsed on this computer with real node programs, as it will be done on Cloudflare:
//   1. a keyless maker runs the chain alone (as the live leader does), keeping its chain on disk; a follower copies it;
//   2. both restart in the swarm from their stored chains (SWARM=1): the maker keeps its keys and its license;
//      the follower, told only its new owner's address, makes its own keys and asks for a license;
//   3. the owner licenses it with a small stake (69 DZY, 3 years: the seat price): a standby maker;
//   4. payments become final on both; the leader stops: the standby keeps making blocks; the leader comes back: they settle.
// Run: node chain/node/goswarm.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey } from '../src/crypto.ts';
import { signTx, testCrewFrom, testRaffleFrom, testTurnsFrom } from '../src/ledger.ts';
import { testHeartFrom, testTimeFrom, testProofFrom, testFutureFrom } from '../src/heart.ts';
import { TicketBook } from '../src/tickets.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dznye-goswarm-test', DZY = 100_000_000;
const founder = await newKey(), owner2 = await newKey(), user = await newKey(), shop = await newKey();
testCrewFrom(CHAIN, 1); testHeartFrom(CHAIN, 2, [founder.address]); testTimeFrom(CHAIN, 2); testProofFrom(CHAIN, 2); testFutureFrom(CHAIN, 2); testRaffleFrom(CHAIN, 2); testTurnsFrom(CHAIN, 2);
const sun = { chain: CHAIN, time: Date.now(), validators: [founder.address], seedWait: 0, sales: [founder, user].map((k) => ({ to: k.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 'test' })) };
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const get = async (url, p) => (await fetch(url + p)).json();
const post = async (url, tx) => { const r = await fetch(url + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }) }); return { status: r.status, ...(await r.json()) }; };
const signed = async (url, who, type, data, hand) => signTx((hand ?? who).secret, { chain: CHAIN, from: who.address, nonce: (await get(url, '/account/' + who.address)).nextNonce, type, data, ...(hand ? { signer: hand.address } : {}) });
const until = async (what, cond, ms = 60_000) => { const end = Date.now() + ms; for (;;) { if (await cond().catch(() => false)) return; if (Date.now() > end) throw new Error('timed out waiting for: ' + what); await new Promise((r) => setTimeout(r, 250)); } };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const test = async (name, fn) => { const t = Date.now(); const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : '', `(${((Date.now() - t) / 1000).toFixed(1)}s)`); };
const open = new Set(), dirs = [];
const start = async (o) => { const n = await startNode(o); open.add(n); return n; };
const stop = async (n) => { await n.stop(); open.delete(n); };
try {
	const lp = await freePort(), lUrl = `http://127.0.0.1:${lp}`, fp = await freePort(), fUrl = `http://127.0.0.1:${fp}`;
	const leaderDir = mkdtempSync(join(tmpdir(), 'goswarm-l-')), followerDir = mkdtempSync(join(tmpdir(), 'goswarm-f-')); dirs.push(leaderDir, followerDir);
	const nodeSecret = randomBytes(32).toString('hex'), hand = await newKey(), SIZE = 256, book = new TicketBook(nodeSecret, SIZE);
	const makerCfg = { address: founder.address, node: nodeSecret, hand, bookSize: SIZE };
	let leader, follower;

	await test('as live today: one keyless maker runs the chain, keeping it on disk; a follower copies it to its own disk', async () => {
		const old = await start({ port: await freePort(), sun, validator: founder, blockMs: 50, snapshotEvery: 1, allowLocalPeers: true });
		await post(old.url, await signed(old.url, user, 'transfer', { asset: 'DZY', to: shop.address, amount: DZY })); await until('block 2', async () => old.core.state.height >= 2);
		{ const r0 = await post(old.url, await signed(old.url, founder, 'node.register', { amount: 2_000 * DZY, days: 365, root: book.root(0), seed: book.seed, hand: hand.address })); assert.equal(r0.ok, true, r0.error); }
		await post(old.url, await signed(old.url, user, 'transfer', { asset: 'DZY', to: shop.address, amount: DZY })).catch(() => {});
		await until('the hand-over', async () => old.core.handedOver === true);
		leader = await start({ dataDir: leaderDir, port: lp, sun, maker: makerCfg, snapshotFrom: old.url, trust: old.core.state.last, blockMs: 50, snapshotEvery: 1, publicUrl: lUrl, allowLocalPeers: true });
		await stop(old);
		const h0 = leader.core.state.height;
		assert.equal((await post(lUrl, await signed(lUrl, user, 'transfer', { asset: 'DZY', to: owner2.address, amount: 200 * DZY }))).ok, true); // the second owner's stake, from someone's DZY
		await until('a block by the maker', async () => leader.core.state.height > h0);
		follower = await start({ dataDir: followerDir, port: fp, follow: lUrl, followMs: 200, snapshotFrom: lUrl, trust: leader.core.state.last, publicUrl: fUrl, allowLocalPeers: true });
		await until('the follower caught up', async () => follower.core.state.last === leader.core.state.last);
		return `both at block ${leader.core.state.height}`;
	});

	await test('both restart in the swarm from their stored chains: the maker keeps its license; the follower, told only its owner, asks for one', async () => {
		const h = leader.core.state.height;
		await stop(follower); await stop(leader);
		leader = await start({ dataDir: leaderDir, port: lp, sun, swarmMode: true, peers: [fUrl], maker: makerCfg, publicUrl: lUrl, blockMs: 50, watchMs: 500, allowLocalPeers: true });
		follower = await start({ dataDir: followerDir, port: fp, sun, swarmMode: true, peers: [lUrl], maker: { address: owner2.address, node: '', hand: { address: '', secret: '' } }, publicUrl: fUrl, blockMs: 50, watchMs: 500, allowLocalPeers: true });
		assert.ok(!leader.core.broken, leader.core.broken); assert.ok(!follower.core.broken, follower.core.broken);
		assert.ok(leader.core.state.height >= h, 'the leader lost blocks');
		const l = await get(fUrl, '/license'); assert.equal(l.licensed, false); assert.equal(l.ask.type, 'node.register');
		assert.equal((await get(lUrl, '/license')).licensed, true, 'the leader lost its license');
		return `restarted at block ${leader.core.state.height}`;
	});

	await test('the owner licenses the follower from its wallet with 69 DZY for 3 years (the seat price): a standby maker', async () => {
		const { fromStake: _f, ...ask } = (await get(fUrl, '/license')).ask.data;
		const r = await post(lUrl, await signed(lUrl, owner2, 'node.register', { ...ask, amount: 69 * DZY, days: 1095 }));
		assert.equal(r.ok, true, r.error);
		await until('licensed', async () => (await get(fUrl, '/license')).licensed, 90_000);
		await until('in the draw', async () => follower.core.state.validators.includes(owner2.address), 5_400_000);
		return `crew: ${follower.core.state.validators.length} nodes`;
	});

	await test('payments sent to either node become final on both, in the same blocks', async () => {
		const sent = [];
		for (let i = 0; i < 4; i++) { const u = i % 2 ? fUrl : lUrl, tx = await signed(u, user, 'transfer', { asset: 'DZY', to: shop.address, amount: (i + 1) * 1_000_000 }); const r = await post(u, tx); assert.equal(r.ok, true, r.error); sent.push(tx.sig); await pause(1_500); }
		const finalSigs = async (u) => new Set((await get(u, '/blocks?from=1&limit=1000')).blocks.flatMap((b) => b.txs.map((x) => x.sig)));
		await until('all final on both', async () => { for (const u of [lUrl, fUrl]) { const s = await finalSigs(u); if (!sent.every((x) => s.has(x))) return false; } return true; }, 120_000);
		const [a, b] = await Promise.all([lUrl, fUrl].map(async (u) => (await get(u, '/swarm/tip')).final));
		return `final at ${a.height} / ${b.height}`;
	});

	await test('the leader stops: the standby keeps making blocks; the leader comes back: it catches up and the blocks settle', async () => {
		await stop(leader);
		const h0 = (await get(fUrl, '/swarm/tip')).best.height;
		const tx = await signed(fUrl, user, 'transfer', { asset: 'DZY', to: shop.address, amount: 7_000_000 });
		assert.equal((await post(fUrl, tx)).ok, true);
		await until('a block by the standby alone', async () => (await get(fUrl, '/swarm/tip')).best.height > h0, 90_000);
		const best = await get(fUrl, '/swarm/tip');
		leader = await start({ dataDir: leaderDir, port: lp, sun, swarmMode: true, peers: [fUrl], maker: makerCfg, publicUrl: lUrl, blockMs: 50, watchMs: 500, allowLocalPeers: true });
		await until('the payment final on both', async () => { for (const u of [lUrl, fUrl]) { const s = new Set((await get(u, '/blocks?from=1&limit=1000')).blocks.flatMap((b) => b.txs.map((x) => x.sig))); if (!s.has(tx.sig)) return false; } return true; }, 120_000);
		const [a, b] = await Promise.all([lUrl, fUrl].map((u) => get(u, '/blocks?from=1&limit=1000')));
		// each started from a snapshot at its own block, so their stored blocks start at different heights: compare by height
		const roots = new Map(b.blocks.map((x) => [x.height, x.stateRoot])), both = a.blocks.filter((x) => roots.has(x.height)), k = both.length;
		assert.ok(k > 10, `only ${k} final blocks held by both`);
		const bad = both.find((x) => x.stateRoot !== roots.get(x.height));
		if (bad) { const other = b.blocks.find((x) => x.height === bad.height), brief = (x) => x && ({ height: x.height, prev: x.prev?.slice(0, 12), time: x.time, maker: (x.maker ?? x.proposer ?? '').slice(0, 12), txs: x.txs.map((t) => t.type), root: x.stateRoot.slice(0, 12) });
			console.error('first difference', JSON.stringify({ leader: brief(bad), standby: brief(other), leaderNext: brief(a.blocks.find((x) => x.height === bad.height + 1)), standbyPrev: brief(b.blocks.find((x) => x.height === bad.height - 1)), leaderFrom: a.blocks[0]?.height, standbyFrom: b.blocks[0]?.height }, null, 1)); }
		assert.deepEqual(both.map((x) => x.stateRoot), both.map((x) => roots.get(x.height)), 'the two nodes stored different final blocks');
		return `standby made block ${best.best.height} alone; ${k} final blocks agree after the leader came back`;
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { for (const n of open) await n.stop().catch(() => {}); for (const d of dirs) rmSync(d, { recursive: true, force: true }); }
