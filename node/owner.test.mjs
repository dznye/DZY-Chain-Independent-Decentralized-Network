// launch/owner.mjs, the owners' launch steps, run as the owner would (its own process, the PIN typed on its input) against
// a real node on dzy-mainnet rules: the founder's backup pays an owner, then licenses a node from a node keys file.
// Run: node chain/node/owner.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { newKey } from '../src/crypto.ts';
import { deriveHidden, newMaster, sealSafe } from '../src/safe.ts';
import { testAllocFrom } from '../src/ledger.ts';
import { testHeartFrom } from '../src/heart.ts';
import { startNode } from './server.mjs';

const CHAIN = 'dzy-mainnet', DZY = 100_000_000, PIN = 'correct horse battery 42';
const dir = mkdtempSync(join(tmpdir(), 'owner-test-')), tool = fileURLToPath(new URL('../launch/owner.mjs', import.meta.url));
const masters = [newMaster(), newMaster()], owners = await Promise.all(masters.map((m) => deriveHidden(m)));
const files = await Promise.all(masters.map(async (m, i) => { const f = join(dir, `owner-${i + 1}.json`); writeFileSync(f, JSON.stringify(await sealSafe(m, PIN, undefined, { N: 1 << 10 }))); return f; }));
writeFileSync(join(dir, 'dzy-mainnet-owners.json'), JSON.stringify({ owners: owners.map((o, i) => ({ n: i + 1, address: o.address })) }));
const V = await newKey(), F = owners[0];
testAllocFrom(CHAIN, 2, F.address); testHeartFrom(CHAIN, 2, owners.map((o) => o.address));
const sun = { chain: CHAIN, time: Date.now(), validators: [V.address], seedWait: 0, sales: [{ to: F.address, units: 8_500 * DZY, paid: 1_000_000_000, proof: 'test' }] };
const run = (args, pin = PIN) => new Promise((ok) => { const c = spawn(process.execPath, [tool, ...args], { stdio: ['pipe', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d)); c.stdin.end(pin + '\n'); c.on('close', (code) => ok({ code, out })); });
const get = async (u, p) => (await fetch(u + p)).json();
const until = async (what, cond, ms = 30_000) => { const end = Date.now() + ms; for (;;) { if (await cond().catch(() => false)) return; if (Date.now() > end) throw new Error('timed out waiting for: ' + what); await new Promise((r) => setTimeout(r, 300)); } };

let pass = 0, n;
const test = async (name, fn) => { await fn(); pass++; console.log('ok  ', name); };
try {
	n = await startNode({ port: 0, sun, validator: V, blockMs: 50, allowLocalPeers: true });
	await test('show: the backup opens with its PIN and names the founder; a wrong PIN (which opens some other wallet) is caught', async () => {
		const r = await run([files[0], n.url, 'show']);
		assert.equal(r.code, 0, r.out); assert.match(r.out, new RegExp(F.address)); assert.match(r.out, /8500 DZY/);
		const w = await run([files[0], n.url, 'show'], 'not the pin at all');
		assert.equal(w.code, 1, w.out); assert.match(w.out, /wrong PIN/);
	});
	await test('pay: the founder pays owner 2 with a hidden key, and the key turns over', async () => {
		const r = await run([files[0], n.url, 'pay', owners[1].address, '1100']);
		assert.equal(r.code, 0, r.out);
		await until('paid', async () => (await get(n.url, '/account/' + owners[1].address)).balances.DZY === 1_100 * DZY);
		assert.equal((await get(n.url, '/account/' + F.address)).hidden.used, 1);
		assert.doesNotMatch(r.out, new RegExp(F.line), 'the key line is never printed');
	});
	await test('license: owner 2 licenses a node from a node keys file; a file for another owner is refused', async () => {
		const hand = await newKey(), keys = join(dir, 'node.env');
		writeFileSync(keys, `MAKER_ADDRESS=${owners[1].address}\nNODE_SECRET=${randomBytes(32).toString('hex')}\nHAND_ADDRESS=${hand.address}\nHAND_SECRET=${hand.secret}\n`);
		const wrong = await run([files[0], n.url, 'license', keys, '1000']);
		assert.equal(wrong.code, 1); assert.match(wrong.out, /not this owner/);
		const r = await run([files[1], n.url, 'license', keys, '1000', '730']);
		assert.equal(r.code, 0, r.out);
		await until('licensed', async () => !!n.core.state.regs?.[owners[1].address]);
		assert.equal(n.core.state.regs[owners[1].address].hand, hand.address);
	});
	console.log(`\n${pass} tests passed`);
} catch (e) { console.error('FAIL', e.stack ?? e.message); process.exitCode = 1; }
finally { await n?.stop().catch(() => {}); rmSync(dir, { recursive: true, force: true }); }
