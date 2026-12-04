// The Cloudflare node does not save the fingerprint tree (statestore.ts keepTree: false): checks that a restart from
// what it saved gives the very same chain, that a tree saved earlier is never taken for a newer state, that saving it
// again works, and that fewer rows are written. Run: node lean.test.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import { produceBlock, verifyBlock } from './src/block.ts';
import { commit, seal } from './src/layer.ts';
import { loadState, loadTree, saveState, stateTables } from './src/statestore.ts';

globalThis.DZNYE_ROOT_CHECK = true; // every fingerprint is also computed from nothing, and must agree
let pass = 0, failed = 0;
const test = async (name, fn) => { try { const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : ''); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const DZY = 1e8, T0 = 1_800_000_000_000;
const [V, A, B] = await Promise.all([0, 0, 0].map(() => newKey()));
function disk() {
	const db = new DatabaseSync(':memory:'); let rows = 0, rest = '';
	const q = (s, ...a) => { const st = db.prepare(s); if (/^\s*(SELECT|CREATE)/i.test(s)) return st.all(...a); rows += Number(st.run(...a).changes); return []; };
	stateTables(q);
	return { q, get rows() { return rows; }, save: (s, root, opts) => saveState(q, s, root, (t) => { rest = t; }, opts), load: () => loadState(q, () => rest), tree: (s, root) => loadTree(q, s, root) };
}
let chains = 0;
async function chain() {
	const name = `dznye-lean-t${++chains}`; L.testCrewFrom(name, 1);
	const s = await L.sunGenesis({ chain: name, time: T0, validators: [V.address], seedWait: 0, sales: [V, A, B].map((k) => ({ to: k.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 't', ...(k === A ? {} : { lockYears: 5 }) })) });
	seal(s); const c = { s, copy: structuredClone(s), m: 0 }; seal(c.copy); return c;
}
/** one block with a payment in it, checked by a second copy, saved to the disk */
async function block(c, d, opts) {
	const tx = await L.signTx(A.secret, { chain: c.s.chain, from: A.address, nonce: L.nonceOf(c.s, A.address) + 1, type: 'transfer', data: { asset: 'DZY', to: B.address, amount: DZY } });
	const made = await produceBlock(c.s, [tx], T0 + ++c.m * 60_000, V);
	c.s = commit(made.state); d.save(c.s, made.block.stateRoot, opts); c.last = made.block;
}
/** as the node starts: read the state back, try the saved tree, and carry on from there */
async function restart(c, d) {
	const s = d.load(); seal(s); const used = await d.tree(s, c.last.stateRoot);
	assert.equal(await L.stateRoot(s), c.last.stateRoot, 'what was read back is not the state of the last block');
	c.s = s; return used;
}

await test('without the saved tree, a restart gives the very same chain and goes on from it', async () => {
	const c = await chain(), d = disk();
	for (let i = 0; i < 12; i++) await block(c, d, { keepTree: false });
	assert.equal(await restart(c, d), false, 'there is no tree to take');
	assert.equal(d.q('SELECT COUNT(*) AS n FROM tree')[0].n, 0);
	for (let i = 0; i < 5; i++) await block(c, d, { keepTree: false });
	await restart(c, d);
});

await test('a tree saved before the change is never taken for a newer state; saving it again works (going back is safe)', async () => {
	const c = await chain(), d = disk();
	for (let i = 0; i < 4; i++) await block(c, d);
	assert.equal(await restart(c, d), true, 'the saved tree is used');
	for (let i = 0; i < 4; i++) await block(c, d, { keepTree: false });
	assert.equal(await restart(c, d), false, 'the old tree is left alone');
	for (let i = 0; i < 4; i++) await block(c, d);
	await restart(c, d);
});

await test('fewer rows are written', async () => {
	const count = async (opts) => { const c = await chain(), d = disk(); await block(c, d, opts); const from = d.rows; for (let i = 0; i < 30; i++) await block(c, d, opts); return d.rows - from; };
	const full = await count(), lean = await count({ keepTree: false });
	assert.ok(lean < full * 0.7, `${lean} of ${full}`);
	return `${lean} rows instead of ${full} over 30 blocks`;
});

console.log(`\n${pass} lean storage tests passed${failed ? `, ${failed} FAILED` : ''}`); if (failed) process.exit(1);
