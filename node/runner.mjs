// The easy node: start it once, keep the computer on and online, that is all.
//   node chain/node/runner.mjs                      (or the one-line installers at chain.dznye.com/node/)
//   node chain/node/runner.mjs --payout @yourname   (sends what it earns to your wallet, once a day)
//   node chain/node/runner.mjs --status             (prints its address and state, then stops)
//   node chain/node/runner.mjs --public-url https://node.example.com   (other nodes and wallets can read from it: needs a
//                                                    public address, e.g. a Cloudflare Tunnel to 127.0.0.1:8787, and 1 DZY staked)
//
// What it does by itself:
//   - makes its own key the first time (kept in its folder, used for nothing else) and shows the address to fund;
//   - copies and checks every block of the chain (a follower: it can never create or move anything but its own coins);
//   - as soon as its address holds 1 DZY or more, stakes it, which makes it a checker: a few times an hour it says on
//     the chain which block it checked, and on days it was seen in 12 different hours it shares the checkers' 20% of
//     the validators' daily pay (paid from fees, never from new DZY);
//   - with --payout, sends what it earns beyond its stake to your wallet once a day;
//   - the vault helper (vaultwatch.mjs; --no-vaults turns it off): reads the exchange vaults' payments from this
//     connection and names them to the validators, who check each one on its own chain. No key is used for it.
//   - rests when unused: nobody reading this node for 10 minutes → it copies the chain every 5 minutes, not every 20 s
//     (someone reading it wakes it at once; DZNYE_REST=0 turns resting off);
//   - with --public-url (or DZNYE_PUBLIC_URL), announces that address: the node vouches for itself with its own staked key
//     (as a validator's node does), so the chain's /peers lists it while the key has the crew minimum staked.
//   - with --owner <your wallet address or @name> (or DZNYE_OWNER), on a chain with hidden keys (dzy-mainnet): it runs in
//     the swarm like the chain's own nodes. It makes its own keys (kept in its folder; no wallet key is ever on it), asks for
//     a license, and once your wallet licenses it (Me > Help run the chain > License your node, with its --public-url) it
//     makes blocks in turn and is paid each chain day, straight to your wallet. Without --owner it keeps and checks a copy.
// Settings: --data <folder> (default: ~/.dznye-node), --port 8787, --log <file>, --public-url <address>, DZNYE_API (default https://api.dznye.com).
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { newKey, sign } from '../src/crypto.ts';
import { volunteerMessage } from '../src/ledger.ts';
import { Client } from '../src/client.ts';
import { startNode } from './server.mjs';
import { watchVaults } from './vaultwatch.mjs';
import { liveGenesis } from '../launch/live.mjs';

const DZY = 100_000_000, KEEP = DZY / 100; // 0.01 DZY stays unstaked, for fees
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
const API = (process.env.DZNYE_API ?? 'https://api.dznye.com').replace(/\/+$/, '');
const home = arg('data') ?? join(homedir(), '.dznye-node'), keyFile = join(home, 'key.json');
const logFile = arg('log'); // background runs (the installers) keep their lines here
const say = (t) => { const line = `${new Date().toISOString().slice(0, 16).replace('T', ' ')}  ${t}`; console.log(line); if (logFile) try { appendFileSync(logFile, line + String.fromCharCode(10)); } catch { /* the log is a convenience */ } };
const dzy = (n) => (n / DZY).toLocaleString('en-US', { maximumFractionDigits: 4 });

mkdirSync(home, { recursive: true });
if (!existsSync(keyFile)) {
	writeFileSync(keyFile, JSON.stringify(await newKey(), null, '\t') + '\n');
	try { chmodSync(keyFile, 0o600); } catch { /* Windows keeps it in the user's own folder */ }
}
const key = JSON.parse(readFileSync(keyFile, 'utf8'));
const client = new Client(API);
const stakeOf = (a) => a?.stake?.bond ?? 0, liquid = (a) => a?.balances?.DZY ?? 0;

if (process.argv.includes('--status')) {
	const a = await client.account(key.address).catch(() => null);
	console.log(`Address: ${key.address}\nStaked:  ${dzy(stakeOf(a))} DZY\nFree:    ${dzy(liquid(a))} DZY\nFolder:  ${home}`);
} else await run(); // (no process.exit here: on Windows it can trip over a closing network handle)

async function run() {
// a new block about once a minute: asking every 20 seconds keeps up, and spares the chain's API (every 2 seconds was 43,000 requests a day)
// the chain's starting settings from the file shipped with this code (its hash is checked against them on every start),
// so the node starts from its own copy even when the API does not answer (and serves that copy at 127.0.0.1:8787)
const genesisFile = API === 'https://api.dznye.com' ? liveGenesis()?.path : undefined; // the live chain's (chain/launch/live.mjs)
// a public address: other nodes and wallets can read from this node; it vouches for itself with its own staked key
const publicUrl = (arg('public-url') ?? process.env.DZNYE_PUBLIC_URL ?? '').replace(/\/+$/, '') || undefined;
let operator;
if (publicUrl) {
	if (!/^https:\/\/[^\s/?#]+$/.test(publicUrl)) { console.log(`--public-url ${publicUrl}: give an https address with no path, like https://node.example.com`); process.exit(1); }
	const info = await client.info().catch(() => null);
	if (info?.chain) operator = { address: key.address, sig: await sign(key.secret, volunteerMessage(info.chain, publicUrl)) };
	else say(`--public-url ${publicUrl}: the chain is not answering, so the node cannot vouch for that address; restart it when it is`);
}
// first start: begin at the chain's latest snapshot (well under two minutes) when a second node holds the very same
// block; --full instead replays and checks every block from the first (minutes more, and trusts nobody's word)
let quick = {};
// the second node: DZNYE_WITNESS, or one of the nodes the chain itself lists (each licensed node checks in with its address)
const witnessOf = async (get) => {
	if (process.env.DZNYE_WITNESS) return process.env.DZNYE_WITNESS.replace(/[/]+$/, '');
	const nodes = Object.values((await get(API + '/nodes')).nodes ?? {}).map((n) => n.url).filter((u) => typeof u === 'string' && /^https:\/\//.test(u) && u.replace(/[/]+$/, '') !== API);
	if (!nodes.length) throw new Error('the chain lists no second node to compare with');
	return nodes[0].replace(/[/]+$/, '');
};
let WITNESS = '';
if (genesisFile && !process.argv.includes('--full') && !existsSync(join(home, 'data'))) {
	try {
		const get = async (u) => (await fetch(u, { signal: AbortSignal.timeout(15_000) })).json();
		WITNESS = await witnessOf(get);
		const snap = (await get(API + '/')).snapshot, next = (await get(`${WITNESS}/blocks?from=${snap.height + 1}&limit=1`)).blocks?.[0];
		if (next?.height !== snap.height + 1 || next.prev !== snap.hash) throw new Error('the second node does not hold that block');
		quick = { snapshotFrom: API, trust: snap.hash };
		say(`starting from block ${snap.height.toLocaleString('en-US')}, which ${WITNESS} also holds`);
	} catch (e) { say(`checking every block from the first (a quick start was not possible: ${e.message})`); }
}
// dzy-mainnet signs with hidden keys only: this node's own plain key can stake nothing there. It earns as a licensed node of
// its owner's wallet instead (--owner), in the swarm with the chain's other nodes
const info0 = await client.info().catch(() => null), hidden = !!info0?.hiddenKeys, ownerArg = arg('owner') ?? process.env.DZNYE_OWNER;
let owner = null, swarm = {};
if (ownerArg) {
	owner = /^[0-9a-f]{64}$/.test(ownerArg) ? ownerArg : await client.whoIs(ownerArg).catch(() => null);
	if (!owner) { say(`--owner ${ownerArg}: no such wallet (or the chain is not answering); start again when it is`); process.exit(1); }
	if (!hidden) say('--owner is for a chain with hidden keys (dzy-mainnet); this one stakes with the node’s own key: ignored');
	else {
		const peers = Object.values((await client.get('/nodes').catch(() => ({}))).nodes ?? {}).map((n) => n.url).filter((u) => typeof u === 'string' && /^https:\/\//.test(u) && u !== publicUrl);
		if (!peers.length) { say('the chain lists no nodes to join right now; start again in a few minutes'); process.exit(1); }
		// looks as the chain's own Cloudflare nodes do: every 5 minutes when nothing is happening (sooner when a payment or a block
		// comes, and at its own turn), not every 2 s. Each look asks a peer how far it is, and the peers are the chain's
		// Cloudflare nodes, which share a free plan's daily requests: a home node looking every 2 s used about 43,000 of
		// them a day (live, 9 to 11 Dec 2026, every node out of requests by the afternoon). DZNYE_SWARM_IDLE_MS to change it.
		swarm = { swarmMode: true, peers, maker: { address: owner, node: '', hand: { address: '', secret: '' } }, ...(publicUrl ? { publicUrl } : {}), swarmTickMs: 1_500, swarmIdleMs: Math.max(2_000, Number(process.env.DZNYE_SWARM_IDLE_MS) || 300_000) };
	}
}
const node = await startNode({ ...quick, ...(swarm.swarmMode ? swarm : { follow: API }), genesisFile, followMs: Number(process.env.FOLLOW_MS) || 20_000, rest: process.env.DZNYE_REST === '0' ? null : {}, dataDir: join(home, 'data'), port: Number(arg('port') ?? process.env.PORT ?? 8787), host: '127.0.0.1', checker: key, ...(publicUrl && operator ? { publicUrl, operator } : {}) });
say(`Dznye node running. Keep this computer on and online; nothing else to do.`);
if (swarm.swarmMode) say(publicUrl ? `in the swarm for ${owner}: license it from that wallet (Me > Help run the chain > License your node) with the address ${publicUrl}` : `in the swarm for ${owner}: give it a public address (--public-url, e.g. a Cloudflare Tunnel) so your wallet can license it and others can reach it`);
else if (hidden) say('this chain signs with hidden keys: to earn, start this node with --owner <your wallet address or @name> and license it from that wallet');
say(`Its address: ${key.address}`);
if (!process.argv.includes('--no-vaults')) { watchVaults({ api: API, dataDir: home, say: (t) => say('vaults: ' + t), doubt: (id) => client.send(key, 'x.doubt', { id }) }); say('vault helper on: payments into the exchange vaults are named to the chain from this connection'); }

let payTo = null, paidDay = '', warned = 0;
const payout = arg('payout');
if (payout) payTo = /^[0-9a-f]{64}$/.test(payout) ? payout : await client.whoIs(payout);
if (payout && !payTo) say(`--payout ${payout}: not found right now (is the chain answering?); asked again at each look`);

async function look() {
	if (hidden) { const s = node.core.followed ?? node.core.state; if (node.core.alert) return say(`ALERT: ${node.core.alert}`); if (s) say(`block ${Number(s.height).toLocaleString('en-US')} checked${swarm.swarmMode ? ' · in the swarm' : ''}`); return; } // (a plain key stakes and sends nothing here: the owner's wallet does)
	if (payout && !payTo) payTo = /^[0-9a-f]{64}$/.test(payout) ? payout : await client.whoIs(payout).catch(() => null); // a name not found at start (the chain was down): try again
	const a = await client.account(key.address).catch(() => null);
	if (!a) return say('the chain is not answering right now; trying again in a minute');
	const staked = stakeOf(a), free = liquid(a), s = node.core.followed ?? node.core.state;
	if (node.core.alert) return say(`ALERT: ${node.core.alert} (it stops vouching for the chain until this is resolved)`);
	// stake what arrived: 1 DZY or more makes it a checker
	if (staked < DZY && staked + free - KEEP >= DZY) { // only until it is a checker: what it earns after that stays free (paid out with --payout)
		await client.send(key, 'stake.bond', { amount: free - KEEP }).then(() => say(`staked ${dzy(free - KEEP)} DZY: checking in for the checkers' share`)).catch((e) => say('could not stake yet: ' + e.message));
		return;
	}
	if (!staked && Date.now() - warned > 3_600_000) { warned = Date.now(); say(`To start earning, send 1.01 DZY or more to ${key.address}`); }
	// once a day, earnings beyond the stake go to the owner's wallet
	const day = new Date().toISOString().slice(0, 10);
	if (payTo && day !== paidDay && free > KEEP * 2) {
		paidDay = day;
		await client.send(key, 'transfer', { asset: 'DZY', to: payTo, amount: free - KEEP }).then(() => say(`sent ${dzy(free - KEEP)} DZY to ${payout}`)).catch((e) => say('payout failed: ' + e.message));
	}
	if (s) say(`block ${Number(s.height).toLocaleString('en-US')} checked · staked ${dzy(staked)} DZY${free > KEEP ? ` · ${dzy(free)} free` : ''}`);
}
await look();
setInterval(() => look().catch((e) => say("error: " + e.message)), Number(process.env.RUNNER_EVERY_MS) || 10 * 60_000); // a look every 10 minutes
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => node.stop().then(() => process.exit(0)));
}
