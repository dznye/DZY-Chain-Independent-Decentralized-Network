// Several vault signers against the real contracts (vaults/evm), on a local Ethereum chain (Foundry's anvil): the chain's
// encoders (src/xrelease.ts) must give exactly the contract's digests and calls. A vault held by one key (as the live vaults
// are) hands its signers to three licensed nodes' keys, signed by that one key; then a payout needs the three, and two are
// not enough. Both the first vault (DznyeVault, the live ones) and the second (DznyeVault2). Needs Foundry (FOUNDRY=<folder>,
// else ~/.foundry/bin or ~/tools/foundry). Run: node chain/node/vaultsign.test.mjs
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { keccak256 } from '../src/secp.ts';
import { evmAddressOf } from '../src/evmsign.ts';
import { decodeSigners, releaseCall, releaseDigest, setSignersCall, signersDigest, signReleaseWith, signSignersWith, sortSigs, SIGNERS_SELECTOR, SETID_SELECTOR, vaultKeyOf } from '../src/xrelease.ts';

const FOUNDRY = process.env.FOUNDRY || [homedir() + '/.foundry/bin', homedir() + '/tools/foundry'].find((d) => existsSync(d + '/anvil') || existsSync(d + '/anvil.exe')) || '', exe = (n) => `${FOUNDRY}/${n}${process.platform === 'win32' ? '.exe' : ''}`;
if (!existsSync(exe('anvil')) || !existsSync(exe('forge'))) { console.log('skipped: Foundry not found (set FOUNDRY to its folder)'); process.exit(0); }
const VAULTS = fileURLToPath(new URL('../vaults/evm/', import.meta.url));
execFileSync(exe('forge'), ['build', '--root', VAULTS, ...(existsSync(exe('solc')) ? ['--use', exe('solc')] : [])], { stdio: 'ignore' });
const code = (n) => JSON.parse(readFileSync(VAULTS + `out/${n}.sol/${n}.json`, 'utf8')).bytecode.object;
const enc = new TextEncoder(), hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const sel = (sig) => hex(keccak256(enc.encode(sig))).slice(0, 8), w = (n) => BigInt(n).toString(16).padStart(64, '0'), aw = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const port = await freePort(), anvil = spawn(exe('anvil'), ['--chain-id', '8453', '--port', String(port), '--silent'], { stdio: 'ignore' });
let rid = 0; const rpc = async (method, params = []) => { const r = await (await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }) })).json(); if (r.error) throw new Error(r.error.message); return r.result; };
for (let i = 0; i < 100; i++) { try { await rpc('eth_chainId'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
const receipt = async (h) => { for (let i = 0; i < 200; i++) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) return r; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('no receipt'); };
const ETH = 10n ** 18n, key = () => vaultKeyOf(randomBytes(32).toString('hex'));

let pass = 0; const test = async (name, fn) => { const note = await fn(); pass++; console.log('ok  ', name, note ? '— ' + note : ''); };
try {
	const [deployer, buyer, payee, relayer, guardian] = await rpc('eth_accounts');
	const send = async (to, data, value = 0n, from = relayer) => { const r = await receipt(await rpc('eth_sendTransaction', [{ from, to, data, value: '0x' + value.toString(16), gas: '0x' + (3_000_000).toString(16) }])); return r.status === '0x1'; };
	const call = async (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
	for (const kind of ['DznyeVault', 'DznyeVault2']) {
		await test(`${kind}: one key hands its signers to three nodes' keys; a payout then needs those three, two are not enough`, async () => {
			const founder = key(), nodes = [key(), key(), key()], fAddr = evmAddressOf(founder);
			const args = kind === 'DznyeVault' ? w(64) + w(128) + w(1) + aw(fAddr) + w(1) + w(1)
				: w(224) + w(288) + aw(guardian) + w(6 * 3600) + w(352) + w(416) + w(480) + w(1) + aw(fAddr) + w(1) + w(1) + w(1) + aw('0x' + '00'.repeat(20)) + w(1) + w(5n * ETH) + w(1) + w(2n * ETH);
			const d = await receipt(await rpc('eth_sendTransaction', [{ from: deployer, data: code(kind) + args, gas: '0x' + (6_000_000).toString(16) }])); assert.equal(d.status, '0x1');
			const vault = d.contractAddress;
			assert.equal(await send(vault, '0x' + sel('deposit(bytes32)') + w(7), 3n * ETH, buyer), true);
			// the chain's set: the three nodes' keys (ascending), each with its say
			const set = sortSigs(nodes.map((k, i) => ({ signer: evmAddressOf(k), sig: String(i) }))).map((x) => x.signer), powers = [3, 3, 3];
			let setId = Number(BigInt(await call(vault, '0x' + SETID_SELECTOR)));
			const digest = signersDigest({ chainId: 8453, vault, setId, keys: set, powers });
			assert.equal('0x' + hex(digest), await call(vault, '0x' + sel('signersDigest(address[],uint64[])') + w(64) + w(96 + 32 * set.length) + w(set.length) + set.map(aw).join('') + w(set.length) + powers.map(w).join('')), 'the signers digest differs from the contract\'s');
			const handOver = setSignersCall(set, powers, [signSignersWith(founder, { chainId: 8453, vault, setId, keys: set, powers }).sig]);
			assert.equal(await send(vault, handOver), true, 'the vault refused the hand-over');
			const now = decodeSigners(await call(vault, '0x' + SIGNERS_SELECTOR)); assert.deepEqual(now.keys, set); assert.deepEqual(now.powers, powers);
			setId = Number(BigInt(await call(vault, '0x' + SETID_SELECTOR)));
			assert.equal(await send(vault, handOver), false, 'the old signature changed the set again');
			// a payout: all three sign; two are refused (6 of 9 is not more than two thirds)
			const r = { chainId: 8453, vault, setId, id32: '0x' + w(12345), token: '0x' + '00'.repeat(20), to: payee, amount: ETH };
			const sigs = sortSigs(nodes.map((k) => signReleaseWith(k, r)));
			const before = BigInt(await rpc('eth_getBalance', [payee, 'latest']));
			assert.equal(await send(vault, releaseCall(r, sigs.slice(0, 2).map((x) => x.sig))), false, 'two of three paid');
			assert.equal(await send(vault, releaseCall(r, [signReleaseWith(founder, r).sig])), false, 'the old key still pays');
			assert.equal(await send(vault, releaseCall(r, sigs.map((x) => x.sig))), true, 'the three could not pay');
			assert.equal(BigInt(await rpc('eth_getBalance', [payee, 'latest'])) - before, ETH, 'not paid exactly');
			assert.equal(await send(vault, releaseCall(r, sigs.map((x) => x.sig))), false, 'paid twice');
			assert.equal('0x' + hex(releaseDigest(r)), await call(vault, '0x' + sel('releaseDigest(bytes32,address,address,uint256)') + w(12345) + aw(r.token) + aw(payee) + w(ETH)));
			return `set ${setId}: 3 nodes, 1 ETH paid with 3 signatures`;
		});
	}
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { anvil.kill(); }
