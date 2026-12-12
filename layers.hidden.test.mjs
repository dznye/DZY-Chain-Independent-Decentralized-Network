// Coin layers on a hidden-key chain (dzy-mainnet): an account has no plain key there, so
//   - your own forced withdrawal (layer.force) is yours because the transaction is signed by your hidden key;
//   - a step the operator proves for you (layer.prove) carries your APP key's signature (key.app on the chain).
// Run: node layers.hidden.test.mjs
import assert from 'node:assert/strict';
import { newKey, newLine, sign } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
import * as Z from './src/zones.ts';

let pass = 0, failed = 0;
const test = async (name, fn) => { try { const n = await fn(); pass++; console.log('ok  ', name, n ? '— ' + n : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 6).join(' | ')); } };
const DZY = 100_000_000, dzy = (n) => Math.round(n * DZY), WAIT = 3_600_000;
const V = await newKey(), [OP, A, B, WATCH] = await Promise.all(Array.from({ length: 4 }, () => newLine()));
const appA = await newKey(), appB = await newKey(); // the app keys of A and B (plain keys: they prove who you are to apps, layers included)
let chains = 0;
async function chain() {
	const name = `dzy-zones-h${++chains}`; L.testCrewFrom(name, 1); H.testHeartFrom(name, 2); L.testHiddenFrom(name, 1);
	const s = await L.sunGenesis({ chain: name, time: 1_800_000_000_000, validators: [V.address], seedWait: 0, sales: [OP, A, B, WATCH].map((k) => ({ to: k.address, units: dzy(1_000), paid: dzy(1_000) / 100, proof: 't' })) });
	L.endBlock(s, 1, 0, V.address, s.time + 1000); s.height = 1; assert.ok(s.heart); assert.ok(L.hkOn(s));
	return s;
}
const nOf = (s, k) => s.accounts[k.address]?.hk?.n ?? 0;
const send = async (s, k, type, data = {}) => { s.time += 1000; return L.applyTx(s, await L.signHiddenTx(k.line, nOf(s, k), { chain: s.chain, from: k.address, nonce: L.nonceOf(s, k.address) + 1, type, data }), s.time, V.address); };
const refused = async (s, k, type, data, why) => { const t = s.time; await assert.rejects(() => send(s, k, type, data), why); s.time = t; };
async function layer(s) { await send(s, OP, 'layer.open', { name: 'Fast lane', kind: 'pay', ops: [OP.address], wait: WAIT, asset: 'DZY', bond: dzy(30) }); return Object.keys(s.layers).at(-1); }
const byApp = async (s, id, app, op) => ({ ...op, sig: await sign(app.secret, Z.opMessage(s.chain, id, { ...op, sig: '' })) });
const put = async (s, id, bk, k, n) => { await send(s, k, 'layer.deposit', { id, amount: dzy(n) }); bk.deposit({ to: k.address, amount: dzy(n) }); };
const post = async (s, id, bk) => { const b = bk.seal(); s.time += 20_000; await send(s, OP, 'layer.anchor', { id, ...b }); return b.n; };

await test('your own forced withdrawal: signed by your hidden key, no other signature; nobody else can send it for you', async () => {
	const s = await chain(), id = await layer(s), bk = new Z.ZoneBooks();
	await put(s, id, bk, A, 100); await put(s, id, bk, B, 50); await post(s, id, bk); s.time += WAIT + 1;
	const x = bk.exit(A.address), op = await byApp(s, id, appA, { k: 'w', f: x.at, a: dzy(100), n: x.nonce, to: A.address }); // (a step carries a signature field; on this chain the hidden key is what counts)
	await refused(s, B, 'layer.force', { id, op, bal: x.bal, path: x.path }, /not your account/);
	await send(s, A, 'layer.force', { id, op, bal: x.bal, path: x.path });
	assert.ok(s.layers[id].force[String(x.at)], 'the forced withdrawal is on the chain');
});

await test('a step the operator proves: signed by your app key; another person\'s app key, or none, does not prove it', async () => {
	const s = await chain(), id = await layer(s), bk = new Z.ZoneBooks();
	await put(s, id, bk, A, 100); await put(s, id, bk, B, 50); await post(s, id, bk);
	await send(s, A, 'key.app', { key: appA.address }); await send(s, B, 'key.app', { key: appB.address });
	const f = bk.where.get(A.address), pay = { k: 't', f, t: bk.spotFor(B.address), a: dzy(10), n: bk.accts.get(f).nonce, to: B.address };
	bk.apply(await byApp(s, id, appA, pay));
	const n = await post(s, id, bk);
	await send(s, WATCH, 'layer.ask', { id, n, i: 0 });
	const proof = { id, ...bk.proof(n, 0) };
	await refused(s, OP, 'layer.prove', { ...proof, op: await byApp(s, id, appB, pay) }, /./); // B's app key: not A's step
	await send(s, OP, 'layer.prove', proof);
	assert.equal(s.layers[id].asks, 0, 'the question is answered');
});

await test('without an app key on the chain, nobody can prove a step for you (a forced withdrawal still works)', async () => {
	const s = await chain(), id = await layer(s), bk = new Z.ZoneBooks();
	await put(s, id, bk, A, 100); await put(s, id, bk, B, 50); await post(s, id, bk);
	const f = bk.where.get(A.address), pay = { k: 't', f, t: bk.spotFor(B.address), a: dzy(10), n: bk.accts.get(f).nonce, to: B.address };
	bk.apply(await byApp(s, id, appA, pay)); // signed by a key the chain does not name for A
	const n = await post(s, id, bk);
	await send(s, WATCH, 'layer.ask', { id, n, i: 0 });
	await refused(s, OP, 'layer.prove', { id, ...bk.proof(n, 0) }, /./);
});

console.log(`\n${pass} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
