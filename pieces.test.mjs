// Allyra's pieces (contracts/pieces.json): six seats on a card, switched on by its creator. An open seat is bought at its
// price + 5% (the price to the creator, the 5% to (dzy, Allyra)); a held one is taken by paying its price + 10% (the holder
// gets their price back + 5%, the creator 2%, (dzy, Allyra) 3%), and that becomes its price. Written as attacks.
// Run: node chain/pieces.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canon, newKey } from './src/crypto.ts';
import * as L from './src/ledger.ts';
import * as H from './src/heart.ts';
const { applyTx, balanceOf, contractAddress, DZY, holdings, nonceOf, RULES, signTx, viewContract } = L;

const CHAIN = 'dznye-pieces-test'; // a chain with the Heart rules, as the live chain has (the contract uses sha256)
const auth = await newKey(), maker = await newKey(), bob = await newKey(), eve = await newKey(), amy = await newKey();
const code = JSON.parse(readFileSync(new URL('./contracts/pieces.json', import.meta.url), 'utf8'));
let clock = 1_800_000_000_000;
const tx = (s, who, type, data) => signTx(who.secret, { chain: CHAIN, from: who.address, nonce: nonceOf(s, who.address) + 1, type, data });
const put = async (s, t, rep) => { clock += 1000; s.time = clock; return applyTx(s, await t, clock, auth.address, rep); };
const call = async (s, who, at, fn, args, pay) => { const rep = {}; await put(s, tx(s, who, 'contract.call', { contract: at, fn, args, ...(pay ? { pay: { asset: 'DZY', amount: pay } } : {}) }), rep); return rep; };
const fails = async (s, who, at, fn, args, pay, why) => { const rep = await call(s, who, at, fn, args, pay); assert.match(rep.failed ?? '(it did not fail)', why); };
const view = (s, at, fn, args) => viewContract(s, at, fn, args, clock).value;
const bal = (s, a) => balanceOf(s, a, 'DZY');
const DZ = RULES.saleFeeTo, ITEM = 'sunset-ab12';
const balanced = (s) => { const h = holdings(s); assert.equal(h.DZY, s.assets.DZY.supply, 'no DZY made or lost'); };
let pass = 0;
const test = async (name, fn) => { await fn(); pass++; console.log('ok  ', name); };

L.testCrewFrom(CHAIN, 1); H.testHeartFrom(CHAIN, 2, [auth.address]);
const s = await L.sunGenesis({ chain: CHAIN, time: clock, validators: [auth.address], seedWait: 0, sales: [auth, maker, bob, eve, amy].map((k) => ({ to: k.address, units: 5_000 * DZY, paid: 50 * DZY, proof: 't' })) });
L.endBlock(s, 1, 0, auth.address, clock += 1000); s.height = 1; assert.ok(s.heart, 'the Heart rules are on');
const dep = {}; await put(s, tx(s, maker, 'contract.deploy', { code }), dep); const at = Object.keys(s.contracts ?? {})[0]; if (dep.failed || !at) throw new Error('deploy: ' + (dep.failed ?? 'not created'));
const BASE = 10 * DZY;

await test('only the creator turns a card\'s pieces on; the six seats open on a ladder (each double the last)', async () => {
	await fails(s, bob, at, 'open', [maker.address, ITEM, BASE], 0, /only the card's creator/);
	await fails(s, maker, at, 'open', [maker.address, ITEM, 5], 0, /at least 0.00001 DZY/);
	assert.equal(view(s, at, 'card', [maker.address, ITEM]), '0|000000');
	assert.equal((await call(s, maker, at, 'open', [maker.address, ITEM, BASE])).failed, undefined);
	assert.equal(view(s, at, 'card', [maker.address, ITEM]), '1|000000');
	for (let i = 1; i <= 6; i++) assert.equal(view(s, at, 'seat', [maker.address, ITEM, i]), `|${BASE * 2 ** (i - 1)}`);
	await fails(s, maker, at, 'open', [maker.address, ITEM, BASE], 0, /already on/);
});

await test('an open seat: its price + 5%, the price to the creator and the 5% to (dzy, Allyra); more than that comes back', async () => {
	const m0 = bal(s, maker.address), d0 = bal(s, DZ), b0 = bal(s, bob.address);
	const open = BASE * 1.05;
	await fails(s, bob, at, 'take', [maker.address, ITEM, 1], open - 1, /send the piece's price/);
	assert.equal((await call(s, bob, at, 'take', [maker.address, ITEM, 1], open + 3 * DZY)).failed, undefined);
	assert.ok(b0 - bal(s, bob.address) >= open && b0 - bal(s, bob.address) < open + DZY / 10, 'bob paid the price + 5% (and the chain fee), the rest came back');
	assert.equal(bal(s, maker.address) - m0, BASE, 'the creator: the whole price');
	assert.equal(bal(s, DZ) - d0, BASE * 0.05, '(dzy, Allyra): the 5%');
	assert.equal(view(s, at, 'seat', [maker.address, ITEM, 1]), `${bob.address}|${BASE}`);
	assert.equal(view(s, at, 'card', [maker.address, ITEM]), '1|100000');
	assert.equal(bal(s, at), 0, 'the contract keeps nothing');
	balanced(s);
});

await test('taking a held seat: its price + 10%; the holder gets their price + 5%, the creator 2%, (dzy, Allyra) 3%', async () => {
	const need = BASE * 1.1, m0 = bal(s, maker.address), d0 = bal(s, DZ), b0 = bal(s, bob.address), e0 = bal(s, eve.address);
	await fails(s, eve, at, 'take', [maker.address, ITEM, 1], need - 1, /send the piece's price/);
	assert.equal((await call(s, eve, at, 'take', [maker.address, ITEM, 1], need)).failed, undefined);
	assert.ok(e0 - bal(s, eve.address) >= need && e0 - bal(s, eve.address) < need + DZY / 10);
	assert.equal(bal(s, bob.address) - b0, BASE * 1.05, 'the holder: their price back + 5%');
	assert.equal(bal(s, maker.address) - m0, BASE * 0.02, 'the creator: 2%');
	assert.equal(bal(s, DZ) - d0, BASE * 0.03, '(dzy, Allyra): 3%');
	assert.equal(view(s, at, 'seat', [maker.address, ITEM, 1]), `${eve.address}|${need}`);
	// and again: the price climbs 10% a time, and the one taken over is paid on their own price
	const need2 = need * 1.1, e1 = bal(s, eve.address);
	assert.equal((await call(s, amy, at, 'take', [maker.address, ITEM, 1], need2)).failed, undefined);
	assert.equal(bal(s, eve.address) - e1, need * 1.05);
	assert.equal(view(s, at, 'seat', [maker.address, ITEM, 1]).split('|')[1], String(need2));
	assert.equal(bal(s, at), 0, 'the contract keeps nothing');
	balanced(s);
});

await test('what is refused: the creator holding a piece, taking your own seat, a seat that is not 1 to 6, a card that is off', async () => {
	await fails(s, maker, at, 'take', [maker.address, ITEM, 2], 20 * DZY, /creator cannot hold/);
	await fails(s, amy, at, 'take', [maker.address, ITEM, 1], 100 * DZY, /already hold/);
	await fails(s, bob, at, 'take', [maker.address, ITEM, 7], 100 * DZY, /seat: 1 to 6/);
	await fails(s, bob, at, 'take', [maker.address, 'other-card', 1], 100 * DZY, /off/);
});

await test('the pieces stay on while any seat is held; only the creator turns them off', async () => {
	await fails(s, bob, at, 'close', [maker.address, ITEM], 0, /only the card's creator/);
	await fails(s, maker, at, 'close', [maker.address, ITEM], 0, /a piece is held/);
	const other = 'empty-cd34';
	await call(s, maker, at, 'open', [maker.address, other, BASE]);
	assert.equal((await call(s, maker, at, 'close', [maker.address, other])).failed, undefined);
	assert.equal(view(s, at, 'card', [maker.address, other]), '0|000000');
	assert.equal(canon(s.contracts[at].storage.dzy), canon(DZ));
});

console.log(`\n${pass} pieces tests passed`);
