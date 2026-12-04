// The exchange's releases (EXCHANGE.md, chain/vaults/evm/src/DznyeVault.sol): what a validator signs so that a vault on an
// Ethereum-style chain pays a sell-back made on Dznye. A validator signs only a payout that is on the chain, not yet paid,
// on a network whose vault is listed (exchangeVaults), for exactly the coin, amount and payee the chain recorded. The
// vault checks that more than two thirds of its validator set's power signed, so no one validator can pay anything.
//
// Each validator's Ethereum key is worked out from its own Dznye secret, so there is no second secret to keep: anyone who
// holds the Dznye key holds this one, and no one else does.
import { sha256 } from './crypto.ts';
import { evmAddressOf, signDigest } from './evmsign.ts';
import { keccak256, SECP_N } from './secp.ts';
import { EVM } from './evm.ts';
import { exchangeVaults, wdzyMint, type State } from './ledger.ts';
import { evmTokenOf } from './xtokens.ts';

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h: string) => Uint8Array.from((h.replace(/^0x/, '').match(/../g) ?? []).map((x) => parseInt(x, 16)));
const word = (n: bigint) => n.toString(16).padStart(64, '0');
const addrWord = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

/** a validator's Ethereum signing key, from its Dznye secret (hex): never 0, always below the curve's order */
export async function evmKeyOf(dznyeSecret: string): Promise<bigint> {
	return (BigInt('0x' + (await sha256('dznye-x-evm-key:' + dznyeSecret))) % (SECP_N - 1n)) + 1n;
}
/** the address a validator's vault signatures come from */
export const evmSignerOf = async (dznyeSecret: string) => evmAddressOf(await evmKeyOf(dznyeSecret));

/** a payout's id as the vault knows it: one per payout per chain, so a payout on a test chain is never one on the real one */
export const payoutId32 = (chain: string, id: string) => '0x' + hex(keccak256(enc.encode(`dznye-x-payout:${chain}:${id}`)));

/** exactly DznyeVault.releaseDigest: keccak of abi.encode("dznye-x-release", chainid, vault, setId, id, token, to,
    amount), as an Ethereum signed message */
export function releaseDigest(r: { chainId: number; vault: string; setId: number; id32: string; token: string; to: string; amount: bigint }): Uint8Array {
	const tag = enc.encode('dznye-x-release');
	const head = word(256n) + word(BigInt(r.chainId)) + addrWord(r.vault) + word(BigInt(r.setId)) + r.id32.replace(/^0x/, '').padStart(64, '0') + addrWord(r.token) + addrWord(r.to) + word(r.amount);
	const tail = word(BigInt(tag.length)) + hex(tag).padEnd(Math.ceil(tag.length / 32) * 64, '0');
	const inner = keccak256(unhex(head + tail));
	return keccak256(new Uint8Array([...enc.encode('\x19Ethereum Signed Message:\n32'), ...inner]));
}

/** What the vault pays for a payout, or why this validator will not sign it. `setId`: the vault's current set (the
    caller reads it from the vault; a signature for another set simply fails there). */
export function releaseFor(s: State, payoutId: string, setId: number) {
	const p = s.xpays && Object.hasOwn(s.xpays, payoutId) ? s.xpays[payoutId] : null;
	if (!p) return { error: 'no such payout' } as const;
	if (p.tx) return { error: 'already paid' } as const;
	const chain = EVM[p.net], vault = exchangeVaults(s)[p.net];
	if (!chain) return { error: `${p.net} is not an Ethereum-style network` } as const;
	if (!vault || !/^0x[0-9a-fA-F]{40}$/.test(vault)) return { error: `no vault is listed on ${p.net}` } as const;
	if (!Number.isSafeInteger(setId) || setId < 1) return { error: 'name the vault\'s current set: setId' } as const;
	const t = evmTokenOf(p.net, p.coin); // the network's own coin, or its USDC or USDT (xtokens.ts)
	if (!t) return { error: `${p.coin} is not paid from the vault on ${p.net}` } as const;
	const token = t.token, amount = BigInt(p.amount) * 10n ** BigInt(t.scale); // back from the chain's units to the token's
	return { chainId: chain.id, vault, setId, id32: payoutId32(s.chain, payoutId), token, to: p.to, amount };
}

/* ---- Solana (vaults/sol/src/lib.rs): validators sign with their own Dznye key, which is an Ed25519 key, and the
   program reads the signatures that Solana's Ed25519 program checked in the same transaction ---- */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function fromBase58(s: string): Uint8Array {
	let n = 0n;
	for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('not base58'); n = n * 58n + BigInt(i); }
	const out: number[] = [];
	while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
	for (const c of s) { if (c !== '1') break; out.unshift(0); }
	if (out.length > 32) throw new Error('not a 32-byte address');
	return Uint8Array.from([...new Array(32 - out.length).fill(0), ...out]);
}
const u64le = (n: bigint) => { const b = new Uint8Array(8); let x = n; for (let i = 0; i < 8; i++) { b[i] = Number(x & 255n); x >>= 8n; } return b; };
/** exactly release_message in vaults/sol/src/lib.rs */
export function solReleaseMessage(r: { program: string; setId: number; id32: string; mint: string | null; to: string; amount: bigint }): Uint8Array {
	return new Uint8Array([...enc.encode('dznye-x-release'), ...fromBase58(r.program), ...u64le(BigInt(r.setId)), ...unhex(r.id32), ...(r.mint ? fromBase58(r.mint) : new Uint8Array(32)), ...fromBase58(r.to), ...u64le(r.amount)]);
}
/** What the Solana vault pays for a payout, or why this validator will not sign it */
export function solReleaseFor(s: State, payoutId: string, setId: number, usdcMint: string) {
	const p = s.xpays && Object.hasOwn(s.xpays, payoutId) ? s.xpays[payoutId] : null;
	if (!p) return { error: 'no such payout' } as const;
	if (p.tx) return { error: 'already paid' } as const;
	if (p.net !== 'sol') return { error: 'not a Solana payout' } as const;
	const program = exchangeVaults(s).sol;
	if (!program || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(program)) return { error: 'no vault is listed on sol' } as const;
	if (!Number.isSafeInteger(setId) || setId < 1) return { error: 'name the vault\'s current set: setId' } as const;
	const wdzy = p.coin === 'wDZY' ? wdzyMint(s.chain) : null;
	if (p.coin === 'wDZY' && !wdzy) return { error: 'DZY on Solana has no token on this chain' } as const;
	if (p.coin !== 'SOL' && p.coin !== 'USDC' && p.coin !== 'wDZY') return { error: `${p.coin} is not paid from the Solana vault` } as const;
	return { program, setId, id32: payoutId32(s.chain, payoutId), mint: p.coin === 'SOL' ? null : p.coin === 'wDZY' ? wdzy : usdcMint, to: p.to, amount: BigInt(p.amount) }; // SOL in lamports, USDC in millionths: as the chain counts them
}
/** this validator's Ed25519 signature on a Solana release, with its key (32 bytes, hex: also its Dznye address) */
export async function signSolRelease(dznyeSecret: string, r: Parameters<typeof solReleaseMessage>[0]) {
	const message = solReleaseMessage(r), key = await crypto.subtle.importKey('pkcs8', unhex(dznyeSecret), { name: 'Ed25519' }, false, ['sign']);
	return { message: hex(message), sig: hex(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, message))) };
}

/** this validator's signature (65 bytes, hex) on a release, as the vault checks it, with the key worked out from its
    Dznye secret (the first vaults, DznyeVault.sol, list those keys) */
export async function signRelease(dznyeSecret: string, r: Parameters<typeof releaseDigest>[0]) {
	return signReleaseWith(await evmKeyOf(dznyeSecret), r);
}
/** the same, with a vault key of its own (RAFFLE-CHAIN.md 4.8): one that is NOT worked out from any account key, so
    whoever reads it can sign vault payouts, which the second vault (DznyeVault2.sol) limits, and nothing else */
export function signReleaseWith(key: bigint, r: Parameters<typeof releaseDigest>[0]) {
	const { r: rr, s, odd } = signDigest(key, releaseDigest(r));
	return { signer: evmAddressOf(key), sig: '0x' + word(rr) + word(s) + (odd ? '1c' : '1b') };
}
/** a vault key given as 64 hex digits (with or without 0x): a valid secp256k1 key, or null */
export function vaultKeyOf(text: string): bigint | null {
	const h = text.trim().replace(/^0x/, '');
	if (!/^[0-9a-fA-F]{64}$/.test(h)) return null;
	const k = BigInt('0x' + h);
	return k > 0n && k < SECP_N ? k : null;
}

/* ---- several signers (the swarm: each licensed node signs with its own vault key) ---- */
const selector = (sig: string) => hex(keccak256(enc.encode(sig))).slice(0, 8);
const strTail = (t: Uint8Array) => word(BigInt(t.length)) + hex(t).padEnd(Math.ceil(t.length / 32) * 64, '0');
/** exactly DznyeVault(2).signersDigest: keccak of abi.encode("dznye-x-signers", chainid, vault, setId, keys, powers), as an
    Ethereum signed message (what more than two thirds of the vault's current signers sign to change them) */
export function signersDigest(r: { chainId: number; vault: string; setId: number; keys: string[]; powers: number[] }): Uint8Array {
	const tag = enc.encode('dznye-x-signers'), n = r.keys.length, keysAt = 192 + 32 + Math.ceil(tag.length / 32) * 32, powersAt = keysAt + 32 + 32 * n;
	const head = word(192n) + word(BigInt(r.chainId)) + addrWord(r.vault) + word(BigInt(r.setId)) + word(BigInt(keysAt)) + word(BigInt(powersAt));
	const inner = keccak256(unhex(head + strTail(tag) + word(BigInt(n)) + r.keys.map(addrWord).join('') + word(BigInt(n)) + r.powers.map((p) => word(BigInt(p))).join('')));
	return keccak256(new Uint8Array([...enc.encode('\x19Ethereum Signed Message:\n32'), ...inner]));
}
/** a vault signer's signature on a change of signers */
export function signSignersWith(key: bigint, r: Parameters<typeof signersDigest>[0]) {
	const { r: rr, s, odd } = signDigest(key, signersDigest(r));
	return { signer: evmAddressOf(key), sig: '0x' + word(rr) + word(s) + (odd ? '1c' : '1b') };
}
/** abi encoding of bytes[] of 65-byte signatures */
function sigsArray(sigs: string[]): string {
	const n = sigs.length, offs = sigs.map((_, i) => word(BigInt(32 * n + 128 * i))).join('');
	return word(BigInt(n)) + offs + sigs.map((x) => word(65n) + x.replace(/^0x/, '').padEnd(192, '0')).join('');
}
/** signatures in the order a vault wants them: ascending by signer address, each signer once */
export function sortSigs(list: { signer: string; sig: string }[]): { signer: string; sig: string }[] {
	const seen = new Set<string>(), out: { signer: string; sig: string }[] = [];
	for (const x of [...list].sort((a, b) => (a.signer.toLowerCase() < b.signer.toLowerCase() ? -1 : 1))) { const k = x.signer.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(x); } }
	return out;
}
/** the vault call that pays a payout, with all its signatures (anyone may send it) */
export function releaseCall(r: { id32: string; token: string; to: string; amount: bigint }, sigs: string[]): string {
	return '0x' + selector('release(bytes32,address,address,uint256,bytes[])') + r.id32.replace(/^0x/, '').padStart(64, '0') + addrWord(r.token) + addrWord(r.to) + word(r.amount) + word(160n) + sigsArray(sigs);
}
/** the vault call that changes its signers, with the signatures of its current ones */
export function setSignersCall(keys: string[], powers: number[], sigs: string[]): string {
	const n = keys.length, keysAt = 96, powersAt = keysAt + 32 + 32 * n, sigsAt = powersAt + 32 + 32 * n;
	return '0x' + selector('setSigners(address[],uint64[],bytes[])') + word(BigInt(keysAt)) + word(BigInt(powersAt)) + word(BigInt(sigsAt)) + word(BigInt(n)) + keys.map(addrWord).join('') + word(BigInt(n)) + powers.map((p) => word(BigInt(p))).join('') + sigsArray(sigs);
}
/** decode a vault's signers() answer: (address[] keys, uint64[] powers) */
export function decodeSigners(data: string): { keys: string[]; powers: number[] } {
	const h = data.replace(/^0x/, ''), at = (byte: number) => BigInt('0x' + h.slice(byte * 2, byte * 2 + 64));
	const list = (off: number) => { const n = Number(at(off)); return Array.from({ length: n }, (_, i) => at(off + 32 + 32 * i)); };
	return { keys: list(Number(at(0))).map((x) => '0x' + x.toString(16).padStart(40, '0')), powers: list(Number(at(32))).map(Number) };
}
export const SIGNERS_SELECTOR = selector('signers()'), SETID_SELECTOR = selector('setId()');
