// Vault payouts signed by licensed nodes (the swarm), with real node programs and a real vault on a local Ethereum chain
// (Foundry's anvil, as Base). As on the live chain today, the vault starts with one signer: the validator's key. Two owners
// license nodes that made their own vault keys; the chain lists them as the vault's signers; the validator's node gathers
// the signatures and hands the vault over to them. A buyer deposits and sells back; the two nodes each check the payout on
// their own copy of the chain and sign; any node gathers the signatures into the vault call; the vault pays exactly, once.
// Needs Foundry (FOUNDRY=<folder>, else ~/.foundry/bin or ~/tools/foundry). Run: node chain/node/xvault3.test.mjs
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { newKey } from '../src/crypto.ts';
import { keccak256 } from '../src/secp.ts';
import { evmSignerOf } from '../src/xrelease.ts';
import { signTx, testExchangeFrom, testExchangeVaults, testCrewFrom, testRaffleFrom } from '../src/ledger.ts';
import { testHeartFrom, testTimeFrom, testProofFrom, testFutureFrom } from '../src/heart.ts';
import { startNode } from './server.mjs';

const FOUNDRY = process.env.FOUNDRY || [homedir() + '/.foundry/bin', homedir() + '/tools/foundry'].find((d) => existsSync(d + '/anvil') || existsSync(d + '/anvil.exe')) || '', exe = (n) => `${FOUNDRY}/${n}${process.platform === 'win32' ? '.exe' : ''}`;
if (!existsSync(exe('anvil')) || !existsSync(exe('forge'))) { console.log('skipped: Foundry not found (set FOUNDRY to its folder)'); process.exit(0); }
const VAULTS = fileURLToPath(new URL('../vaults/evm/', import.meta.url));
execFileSync(exe('forge'), ['build', '--root', VAULTS, ...(existsSync(exe('solc')) ? ['--use', exe('solc')] : [])], { stdio: 'ignore' });
const BYTECODE = JSON.parse(readFileSync(VAULTS + 'out/DznyeVault2.sol/DznyeVault2.json', 'utf8')).bytecode.object;
const enc = new TextEncoder(), hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sel = (sig) => hex(keccak256(enc.encode(sig))).slice(0, 8), w = (n) => BigInt(n).toString(16).padStart(64, '0'), aw = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const CHAIN = 'dznye-xvault3-test', DZY = 100_000_000, ETH = 10n ** 18n;
const V = await newKey(), A = await newKey(), B = await newKey(), U = await newKey();
testExchangeFrom(CHAIN, 1); testCrewFrom(CHAIN, 1); testHeartFrom(CHAIN, 2, [V.address]); testTimeFrom(CHAIN, 2); testProofFrom(CHAIN, 2); testFutureFrom(CHAIN, 2); testRaffleFrom(CHAIN, 2);

const port = await freePort(), anvil = spawn(exe('anvil'), ['--chain-id', '8453', '--port', String(port), '--silent'], { stdio: 'ignore' });
let rid = 0; const rpc = async (method, params = []) => { const r = await (await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }) })).json(); if (r.error) throw new Error(r.error.message); return r.result; };
for (let i = 0; i < 100; i++) { try { await rpc('eth_chainId'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
const receipt = async (h) => { for (let i = 0; i < 200; i++) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('no receipt'); };
const sendEth = async (from, to, data, value = 0n) => (await receipt(await rpc('eth_sendTransaction', [{ from, to, data, value: '0x' + value.toString(16), gas: '0x' + (3_000_000).toString(16) }]))).status === '0x1';
const get = async (u, p) => (await fetch(u + p)).json();
const post = async (u, tx) => { const r = await fetch(u + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }) }); return { status: r.status, ...(await r.json()) }; };
const signed = async (u, k, type, data) => signTx(k.secret, { chain: CHAIN, from: k.address, nonce: (await get(u, '/account/' + k.address)).nextNonce, type, data });
const until = async (what, cond, ms = 40_000) => { const end = Date.now() + ms; for (;;) { if (await cond().catch(() => false)) return; if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise((r) => setTimeout(r, 150)); } };
const sun = { chain: CHAIN, time: Date.now(), validators: [V.address], seedWait: 0, sales: [V, A, B, U].map((k) => ({ to: k.address, units: 3_000 * DZY, paid: 30 * DZY, proof: 'test' })) };

let pass = 0; const test = async (name, fn) => { const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : ''); };
const open = [];
try {
	const [deployer, buyer, payee, relayer, guardian] = await rpc('eth_accounts');
	const ports = [await freePort(), await freePort(), await freePort()], urls = ports.map((p) => `http://127.0.0.1:${p}`);
	const node = await startNode({ port: ports[0], sun, validator: V, blockMs: 50, watchMs: 200, peers: urls.slice(1), allowLocalPeers: true,
		evmRpc: (net) => (net === 'base' ? rpc : null), priceRead: async () => ({ ETH: 3_000_000_000 }), xFinalDepth: 0 });
	open.push(node);
	const signersNodes = [];
	for (const [i, owner] of [[1, A], [2, B]]) signersNodes.push(await startNode({ port: ports[i], sun, follow: urls[0], followMs: 200, peers: urls.filter((_, j) => j !== i), maker: { address: owner.address, node: '', hand: { address: '', secret: '' } }, allowLocalPeers: true, evmRpc: (net) => (net === 'base' ? rpc : null) }));
	open.push(...signersNodes);
	let vault, setId;

	await test('the vault starts as the live ones do: one signer, the validator\'s key; it is listed on the chain', async () => {
		const founderSigner = await evmSignerOf(V.secret);
		const args = w(224) + w(288) + aw(guardian) + w(6 * 3600) + w(352) + w(416) + w(480) + w(1) + aw(founderSigner) + w(1) + w(1) + w(1) + aw('0x' + '00'.repeat(20)) + w(1) + w(5n * ETH) + w(1) + w(2n * ETH);
		const r = await receipt(await rpc('eth_sendTransaction', [{ from: deployer, data: BYTECODE + args, gas: '0x' + (6_000_000).toString(16) }]));
		vault = r.contractAddress;
		const l = await (await fetch(urls[0] + '/exchange/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ net: 'base', address: vault, from: Number(BigInt(r.blockNumber)) }) })).json();
		assert.equal(l.ok, true, l.error);
		await until('listed', async () => (await get(urls[0], '/exchange')).coins.ETH.vaults.base?.toLowerCase() === vault.toLowerCase());
	});

	await test('two owners license nodes that made their own vault keys; the chain lists those keys as the vault\'s signers', async () => {
		for (const [i, owner] of [[1, A], [2, B]]) {
			const ask = (await get(urls[i], '/license')).ask.data; assert.match(ask.vault, /^0x[0-9a-f]{40}$/);
			// (these two only check the chain and sign payouts here; their book keys are not on the chain, so they make no blocks)
			const r = await post(urls[0], await signed(urls[0], owner, 'node.register', { amount: 1_000 * DZY, days: 365, root: randomBytes(32).toString('hex'), seed: randomBytes(32).toString('hex'), vault: ask.vault }));
			assert.equal(r.ok, true, r.error);
		}
		await until('both on the chain', async () => (await get(urls[0], '/exchange/signers')).keys.length === 2);
		const set = await get(urls[0], '/exchange/signers');
		const mine = await Promise.all([1, 2].map(async (i) => (await get(urls[i], '/license')).ask.data.vault));
		assert.deepEqual([...set.keys].sort(), [...mine].sort()); assert.deepEqual(set.powers, [1_000, 1_000]);
		return `signers: ${set.keys.map((k) => k.slice(0, 8)).join(', ')}`;
	});

	await test('the validator\'s node gathers the signatures and hands the vault over to the licensed nodes', async () => {
		setId = Number(BigInt(await rpc('eth_call', [{ to: vault, data: '0x' + sel('setId()') }, 'latest'])));
		const r = await get(urls[0], `/exchange/signers-all/base?setId=${setId}`);
		assert.equal(r.signers.length, 1, 'only the vault\'s current signer counts'); assert.equal(r.signers[0].toLowerCase(), (await evmSignerOf(V.secret)).toLowerCase());
		assert.equal(await sendEth(relayer, r.to, r.data), true, 'the vault refused the hand-over');
		setId = Number(BigInt(await rpc('eth_call', [{ to: vault, data: '0x' + sel('setId()') }, 'latest'])));
		return `vault set ${setId}: the two licensed nodes`;
	});

	await test('a buyer deposits and sells back; the two licensed nodes each check and sign the payout; any node gathers them; the vault pays exactly, once', async () => {
		assert.equal(await sendEth(buyer, vault, '0x' + sel('deposit(bytes32)') + U.address, ETH), true);
		await until('the deposit confirmed', async () => (await get(urls[0], '/exchange/' + U.address)).locks.ETH === 1_000_000_000);
		assert.equal((await post(urls[0], await signed(urls[0], U, 'x.close', { coin: 'ETH', net: 'base', to: payee }))).ok, true);
		await until('the payout', async () => (await get(urls[0], '/exchange/' + U.address)).payouts.length === 1);
		const p = (await get(urls[0], '/exchange/' + U.address)).payouts[0];
		await until('the signers hold the payout', async () => !(await get(urls[1], `/exchange/release/${p.id}?setId=${setId}`)).error && !(await get(urls[2], `/exchange/release/${p.id}?setId=${setId}`)).error);
		const r = await get(urls[2], `/exchange/release-all/${p.id}?setId=${setId}`); // gathered by a licensed node, not the validator
		assert.equal(r.signers.length, 2, `${r.signers.length} signatures from the vault's signers`);
		const before = BigInt(await rpc('eth_getBalance', [payee, 'latest']));
		assert.equal(await sendEth(relayer, r.to, r.data), true, 'the vault refused the payout');
		assert.equal(BigInt(await rpc('eth_getBalance', [payee, 'latest'])) - before, BigInt(r.amount), 'not paid exactly');
		assert.equal(await sendEth(relayer, r.to, r.data), false, 'paid twice');
		await until('the chain sees it paid', async () => !!(await get(urls[0], '/exchange/' + U.address)).payouts[0].tx);
		return `paid ${Number(BigInt(r.amount)) / 1e18} ETH, signed by the two licensed nodes; the validator's key no longer pays`;
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { anvil.kill(); for (const n of open) await n.stop().catch(() => {}); testExchangeFrom(CHAIN, null); testExchangeVaults(CHAIN, null); }
