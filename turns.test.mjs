// Backups without repeats (ledger.ts TURNS_FROM, heart.ts turnWithout): rank 0 is drawn exactly as before; every member has
// a turn within the first n ranks, however small its power, so a small node can carry on when a large one stops.
// Run: node turns.test.mjs
import assert from 'node:assert/strict';
import { turnFor, turnWithout } from './src/heart.ts';
import { turnsWithout, testTurnsFrom } from './src/ledger.ts';

let pass = 0; const test = (name, fn) => { fn(); pass++; console.log('ok  ', name); };
const big = 'a'.repeat(64), small = 'b'.repeat(64), mid = 'c'.repeat(64);

test('rank 0 is the same draw as before, at every height', () => {
	const vs = [big, mid, small], pw = { [big]: 1_000_000, [mid]: 5_000, [small]: 69 };
	for (let h = 1; h < 500; h++) assert.equal(turnWithout(vs, pw, 'seed', h, 0), turnFor(vs, pw, 'seed', h, 0));
});

test('two nodes, one 30,000 times smaller: it is always the first backup (before: almost never in 8 ranks)', () => {
	const vs = [big, small], pw = { [big]: 2_100_000, [small]: 69 };
	let before = 0;
	for (let h = 1; h < 300; h++) {
		assert.equal(turnWithout(vs, pw, 'seed', h, 0), big); assert.equal(turnWithout(vs, pw, 'seed', h, 1), small);
		for (let r = 1; r <= 8; r++) if (turnFor(vs, pw, 'seed', h, r) === small) { before++; break; }
	}
	assert.ok(before < 5, `the old draw gave it a turn at ${before} of 299 heights`);
});

test('n members: the first n ranks are all of them, each once; then the order starts over', () => {
	const vs = [big, mid, small, 'd'.repeat(64)], pw = { [big]: 9, [mid]: 3, [small]: 1, ['d'.repeat(64)]: 1 };
	for (let h = 1; h < 200; h++) {
		const first = [0, 1, 2, 3].map((r) => turnWithout(vs, pw, 's', h, r));
		assert.deepEqual([...first].sort(), [...vs].sort());
		assert.equal(turnWithout(vs, pw, 's', h, 4), first[0]);
	}
});

test('only from its block: mainnet from 29,300; other chains never unless a test says so', () => {
	assert.equal(turnsWithout('dznye-mainnet', 29_299), false); assert.equal(turnsWithout('dznye-mainnet', 29_300), true);
	assert.equal(turnsWithout('some-chain', 1e9), false);
	testTurnsFrom('some-chain', 5); assert.equal(turnsWithout('some-chain', 5), true); testTurnsFrom('some-chain', null);
});
console.log(`\n${pass} passed`);
