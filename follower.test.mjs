// A node left running on its own (node.ts follow): a clock that is behind must not leave a lasting alarm, while a block
// that really breaks the rules still does. Run: node follower.test.mjs
import assert from 'node:assert/strict';
import { newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import { produceBlock } from './src/block.ts';
import { NodeCore } from './src/node.ts';
import { commit, seal } from './src/layer.ts';

let pass = 0, failed = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, (e.stack ?? e.message).split('\n').slice(0, 5).join(' | ')); } };
const V = await newKey(), realNow = Date.now, T0 = realNow() - 3_600_000, chain = 'dznye-follow-t';
const sun = { chain, time: T0, validators: [V.address], seedWait: 60, sales: [{ to: V.address, units: 500_000_000_000, paid: 5_000_000_000, proof: 't' }] };
const blocks = [];
{ let s = await L.sunGenesis(sun); seal(s); for (let m = 1; m <= 5; m++) { const made = await produceBlock(s, [], T0 + m * 60_000, V); s = commit(made.state); blocks.push(made.block); } }
const source = (list) => async (path) => { if (path === '/') return { height: list.at(-1).height, last: await (await import('./src/block.ts')).blockHash(chain, list.at(-1)) }; const from = Number(new URL(path, 'http://x').searchParams.get('from')); return { blocks: list.filter((b) => b.height >= from) }; };
async function follower() {
	const kept = new Map(); let state = null;
	const store = { loadState: () => state, commit: (b, s) => { kept.set(b.height, b); state = s; }, queueAdd() {}, queueList: () => [], queueDrop() {}, block: (h) => kept.get(h) ?? null, blocks: () => [], noteGet: () => null, noteSet() {} };
	const core = new NodeCore({ sun, chain, validators: [V.address] }, store, async () => {});
	await core.start(); assert.ok(!core.broken, core.broken); return core;
}
const info = async (core) => (await core.handle({ method: 'GET', path: '/', query: new URLSearchParams(), body: '', auth: '', ip: 'local' })).body;

await test('a clock that is behind: the block waits, with a note, no alarm; once the clock is right it is taken and the note goes', async () => {
	const core = await follower();
	Date.now = () => blocks[2].time - 45_000; // 45 s before the third block: past the 30 s the rules allow
	try { assert.equal(await core.follow(source(blocks), { behindOk: true }), 2); } finally { Date.now = realNow; }
	assert.equal(core.alert, ''); assert.match((await info(core)).clock, /Block 3 .* clock/);
	assert.equal(await core.follow(source(blocks)), 3);
	assert.equal(core.alert, ''); assert.equal((await info(core)).clock, undefined); assert.equal((await info(core)).height, 5);
});

await test('a block dated far ahead is no clock drift: the alarm, as before', async () => {
	const core = await follower();
	Date.now = () => blocks[0].time - 11 * 60_000;
	try { assert.equal(await core.follow(source(blocks), { behindOk: true }), 0); } finally { Date.now = realNow; }
	assert.match(core.alert, /dated in the future/); assert.equal(core.clock, '');
});

await test('a changed block still raises the alarm, and it stays', async () => {
	const core = await follower(), forged = blocks.map((b) => (b.height === 3 ? { ...b, stateRoot: '0'.repeat(64) } : b));
	assert.equal(await core.follow(source(forged)), 2);
	assert.match(core.alert, /Block 3 .* breaks the rules/); assert.equal(core.clock, '');
});

console.log(`\n${pass} follower tests passed${failed ? `, ${failed} FAILED` : ''}`); if (failed) process.exit(1);
