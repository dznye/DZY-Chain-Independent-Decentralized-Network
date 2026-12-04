// The second vault (vaults/evm/src/DznyeVault2.sol) end to end, with a real Ethereum chain on this computer (Foundry's anvil,
// as Base): the validator's node signs vault payouts with a VAULT KEY OF ITS OWN, not one worked out from its account key
// (RAFFLE-CHAIN.md 4.8). The vault is deployed listing that key, with a daily limit and a guardian; a buyer deposits; the
// node confirms it; the buyer sells back; the node signs with the vault key; the vault pays, once. A vault that lists the
// key worked out from the account key is refused by this node. Needs Foundry (anvil, forge, solc): FOUNDRY=<its folder>,
// else ~/.foundry/bin or ~/tools/foundry; without it the test says so and passes nothing. Run: node chain/node/xvault2.test.mjs
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { newKey } from '../src/crypto.ts';
import { keccak256 } from '../src/secp.ts';
import { evmAddressOf } from '../src/evmsign.ts';
import { evmSignerOf, vaultKeyOf } from '../src/xrelease.ts';
import { signTx, testExchangeFrom, testExchangeVaults } from '../src/ledger.ts';
import { startNode } from './server.mjs';

const FOUNDRY = process.env.FOUNDRY || [homedir() + '/.foundry/bin', homedir() + '/tools/foundry'].find((d) => existsSync(d + '/anvil') || existsSync(d + '/anvil.exe')) || '', exe = (n) => `${FOUNDRY}/${n}${process.platform === 'win32' ? '.exe' : ''}`;
if (!existsSync(exe('anvil')) || !existsSync(exe('forge'))) { console.log('skipped: Foundry not found (set FOUNDRY to its folder)'); process.exit(0); }
const VAULTS = fileURLToPath(new URL('../vaults/evm/', import.meta.url));
execFileSync(exe('forge'), ['build', '--root', VAULTS, ...(existsSync(exe('solc')) ? ['--use', exe('solc')] : [])], { stdio: 'ignore' });
const BYTECODE = JSON.parse(readFileSync(VAULTS + 'out/DznyeVault2.sol/DznyeVault2.json', 'utf8')).bytecode.object;

const enc = new TextEncoder(), hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sel = (sig) => hex(keccak256(enc.encode(sig))).slice(0, 8), w = (n) => BigInt(n).toString(16).padStart(64, '0'), aw = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const CHAIN = 'dznye-xvault2-test', DZY = 100_000_000, ETH = 10n ** 18n;
const V = await newKey(), A = await newKey();
const VAULT_KEY = randomBytes(32).toString('hex'); // the vault signer's own key: nothing to do with V's secret
testExchangeFrom(CHAIN, 1);

const port = await freePort(), anvil = spawn(exe('anvil'), ['--chain-id', '8453', '--port', String(port), '--silent'], { stdio: 'ignore' });
const RPC = `http://127.0.0.1:${port}`;
let rid = 0;
async function rpc(method, params = []) { const r = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }) })).json(); if (r.error) throw new Error(r.error.message); return r.result; }
for (let i = 0; i < 100; i++) { try { await rpc('eth_chainId'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
const node = await startNode({ port: 0, sun: { chain: CHAIN, time: Date.now(), validators: [V.address], seedWait: 0, sales: [{ to: V.address, units: 100 * DZY, paid: 20_000_000, proof: 'test' }] }, validator: V, vaultKey: VAULT_KEY, blockMs: 50, watchMs: 200,
	evmRpc: (net) => (net === 'base' ? rpc : null), priceRead: async () => ({ ETH: 3_000_000_000 }), xFinalDepth: 0 });
const get = async (p) => (await fetch(node.url + p)).json();
const send = async (k, type, data) => { const r = await fetch(node.url + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx: await signTx(k.secret, { chain: CHAIN, from: k.address, nonce: (await get('/account/' + k.address)).nextNonce, type, data }) }) }); const d = await r.json(); if (!r.ok) throw new Error(d.error); return d; };
const until = async (what, cond) => { for (let i = 0; i < 150; i++) { if (await cond().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out: ' + what); };
const receipt = async (h) => { for (let i = 0; i < 200; i++) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('no receipt for ' + h); };
const sendEth = async (from, to, data, value = 0n) => { const h = await rpc('eth_sendTransaction', [{ from, to, data: '0x' + data, value: '0x' + value.toString(16), gas: '0x' + (3_000_000).toString(16) }]); const r = await receipt(h); return { h, ok: r.status === '0x1', r }; };
const ethBalance = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));

let pass = 0;
const test = async (name, fn) => { const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : ''); };
try {
	const [deployer, buyer, payee, relayer, guardian] = await rpc('eth_accounts');
	let vault;
	await test('a vault key is 64 hex digits and a valid key; anything else is refused', async () => {
		assert.equal(vaultKeyOf(VAULT_KEY) !== null, true);
		for (const bad of ['', 'zz', '00'.repeat(32), 'ff'.repeat(32), '11'.repeat(31), '11'.repeat(33)]) assert.equal(vaultKeyOf(bad), null, bad);
	});
	await test("the node signs vault payouts with its own vault key, not one worked out from its account key", async () => {
		const s = await get('/exchange/signer');
		assert.equal(s.ownVaultKey, true);
		assert.equal(s.evm, evmAddressOf(vaultKeyOf(VAULT_KEY)));
		assert.notEqual(s.evm, await evmSignerOf(V.secret), 'the vault signer is still the account-derived key');
		return `vault signer ${s.evm}`;
	});
	await test('the second vault is deployed with the vault key, a 5 ETH daily limit and a guardian; the node lists it; a vault listing the account-derived key is refused', async () => {
		const { evm } = await get('/exchange/signer');
		// constructor(address[] keys, uint64[] powers, address guardian, uint64 delay, address[] tokens, uint128[] daily, uint128[] big)
		const args = (signer) => w(224) + w(288) + aw(guardian) + w(6 * 3600) + w(352) + w(416) + w(480)
			+ w(1) + aw(signer) + w(1) + w(1) + w(1) + aw('0x' + '00'.repeat(20)) + w(1) + w(5n * ETH) + w(1) + w(2n * ETH);
		const deploy = async (signer) => { const h = await rpc('eth_sendTransaction', [{ from: deployer, data: BYTECODE + args(signer), gas: '0x' + (5_000_000).toString(16) }]); const r = await receipt(h); assert.equal(r.status, '0x1', 'deploy failed'); return { address: r.contractAddress, block: Number(BigInt(r.blockNumber)) }; };
		const list = async (body) => { const r = await fetch(node.url + '/exchange/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
		const old = await deploy(await evmSignerOf(V.secret));
		const no = await list({ net: 'base', address: old.address, from: old.block });
		assert.equal(no.status, 400); assert.match(no.error, /not this chain's validators/);
		const v = await deploy(evm);
		vault = v.address;
		assert.equal((await list({ net: 'base', address: vault, from: v.block })).ok, true);
		await until('the vault listed', async () => (await get('/exchange')).coins.ETH.vaults.base?.toLowerCase() === vault.toLowerCase());
		const daily = BigInt(await rpc('eth_call', [{ to: vault, data: '0x' + sel('leftToday(address)') + aw('0x' + '00'.repeat(20)) }, 'latest']));
		assert.equal(daily, 5n * ETH);
		return `vault ${vault}: 5 ETH a day, payouts above 2 ETH wait 6 hours`;
	});
	await test('a buyer deposits 1 ETH; the node confirms it on Dznye', async () => {
		assert.equal((await sendEth(buyer, vault, sel('deposit(bytes32)') + A.address, ETH)).ok, true, 'the deposit failed');
		await until('the claims', async () => (await get('/exchange/' + A.address)).locks.ETH === 1_000_000_000);
	});
	await test('the buyer sells back; the node signs with the vault key; the vault pays at once (under the limits), once; the node sees it paid', async () => {
		await send(A, 'x.close', { coin: 'ETH', net: 'base', to: payee });
		await until('the payout', async () => (await get('/exchange/' + A.address)).payouts.length === 1);
		const payout = (await get('/exchange/' + A.address)).payouts[0];
		const setId = Number(BigInt(await rpc('eth_call', [{ to: vault, data: '0x' + sel('setId()') }, 'latest'])));
		const r = await get(`/exchange/release/${payout.id}?setId=${setId}`);
		assert.equal(r.signer, evmAddressOf(vaultKeyOf(VAULT_KEY)), 'not signed by the vault key');
		const sig = r.sig.replace(/^0x/, '');
		const call = sel('release(bytes32,address,address,uint256,bytes[])') + r.id32.replace(/^0x/, '') + aw(r.token) + aw(r.to) + w(r.amount) + w(160) + w(1) + w(32) + w(65) + sig.padEnd(192, '0');
		const before = await ethBalance(payee);
		assert.equal((await sendEth(relayer, vault, call)).ok, true, 'the vault refused the release');
		assert.equal(await ethBalance(payee) - before, BigInt(r.amount), 'not paid exactly');
		await until('the payout marked paid', async () => !!(await get('/exchange/' + A.address)).payouts[0].tx);
		assert.equal((await sendEth(relayer, vault, call)).ok, false, 'a replayed release was paid');
		const left = BigInt(await rpc('eth_call', [{ to: vault, data: '0x' + sel('leftToday(address)') + aw('0x' + '00'.repeat(20)) }, 'latest']));
		assert.equal(left, 5n * ETH - BigInt(r.amount), 'the payout did not count against the day');
		return `paid ${Number(BigInt(r.amount)) / 1e18} ETH; ${Number(left) / 1e18} ETH left today`;
	});
	await test('the guardian can pause the live vault, and it takes nothing', async () => {
		const g0 = await ethBalance(vault);
		assert.equal((await sendEth(guardian, vault, sel('pause(uint64)') + w(3600))).ok, true);
		assert.equal(BigInt(await rpc('eth_call', [{ to: vault, data: '0x' + sel('paused()') }, 'latest'])), 1n);
		assert.equal((await sendEth(relayer, vault, sel('pause(uint64)') + w(3600))).ok, false, 'someone else paused it');
		assert.equal(await ethBalance(vault), g0);
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.message); process.exitCode = 1; }
finally { anvil.kill(); await node.stop(); testExchangeFrom(CHAIN, null); testExchangeVaults(CHAIN, null); }
