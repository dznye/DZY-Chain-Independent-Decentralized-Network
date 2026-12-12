import { signHiddenTx, signPayer, signTx, txMessage, type Tx } from './ledger.ts';
import { keyPrint, lineKey, sign } from './crypto.ts';

/* A small client for any Dznye node: read the chain, and sign and send transactions with a key you hold.
   It is what the command line (cli.mjs) uses, and what any app, server, bot or agent can use. The node never
   sees a secret: transactions are signed here and only the signed result is sent. */

/** A plain key (`secret`), or on a hidden-key chain a key line (`line`: one 32-byte secret, every key of it comes back from it).
    `address` is the account it signs for (for a device line, the account it was added to). */
export interface Key { address: string; secret?: string; line?: string; /** with a line: the public key of `secret`, the account's app key (and Solana address) */ sol?: string }
/** the key number of `line` the chain waits for on `acct` (the node's /account view): the main line's next key, counting
    transactions still waiting; or a device or agent line, found by its fingerprint on the account */
export async function lineTurn(line: string, acct: { hidden?: { fp: string; used: number; nextKey: number }; keys?: string[]; agents?: Record<string, unknown> }): Promise<number> {
	const h = acct.hidden ?? { fp: '', used: 0, nextKey: 0 };
	if ((await keyPrint((await lineKey(line, h.used)).pub)) === h.fp) return h.nextKey;
	const lines = new Set([...(acct.keys ?? []), ...Object.keys(acct.agents ?? {})]);
	// a device or agent line moves one key per transaction: look from where it was last found (an agent paying per request
	// signs thousands of times; counting up from key 0 each time would grow slower with every payment)
	const from = turnSeen.get(line) ?? 0;
	for (let i = 0; i < 100_000; i++) { const n = (from + i) % 100_000; if (lines.has(await keyPrint((await lineKey(line, n)).pub))) { turnSeen.set(line, n); return n; } }
	throw new Error('this key line cannot sign for that account');
}
const turnSeen = new Map<string, number>();
/** where a device or agent line is now, without the long search: its key number and fingerprint when the account lists it
    among the first `upTo` keys from where it was last seen, else null (an agent line no account has given a budget yet) */
export async function lineFind(line: string, acct: { keys?: string[]; agents?: Record<string, unknown> }, upTo = 2_000): Promise<{ n: number; fp: string } | null> {
	const lines = new Set([...(acct.keys ?? []), ...Object.keys(acct.agents ?? {})]), from = turnSeen.get(line) ?? 0;
	for (let n = from; n < from + upTo; n++) { const fp = await keyPrint((await lineKey(line, n)).pub); if (lines.has(fp)) { turnSeen.set(line, n); return { n, fp }; } }
	return null;
}
/** sign as `key`: plainly, or with its hidden key line */
export async function signAs(key: Key, acct: Parameters<typeof lineTurn>[1], t: Omit<Tx, 'sig' | 'payerSig' | 'key' | 'next'>): Promise<Tx> {
	if (key.line) return signHiddenTx(key.line, await lineTurn(key.line, acct), t);
	if (!key.secret) throw new Error('this key has no secret');
	return signTx(key.secret, t);
}

/** "1.5" → 1500000 for a coin with 6 decimals. Text only, no floating point. Null when it is not a valid amount. */
export function toParts(text: string, decimals: number): number | null {
	const m = /^(\d{1,12})(?:\.(\d*))?$/.exec(String(text).trim());
	if (!m || (m[2] ?? '').length > decimals) return null;
	const n = Number(m[1] + (m[2] ?? '').padEnd(decimals, '0'));
	return Number.isSafeInteger(n) && n > 0 ? n : null;
}
/** 1500000 → "1.5" for a coin with 6 decimals */
export function fromParts(parts: number, decimals: number): string {
	const s = String(Math.trunc(parts)).padStart(decimals + 1, '0');
	const whole = s.slice(0, s.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	const frac = decimals ? s.slice(-decimals).replace(/0+$/, '') : '';
	return frac ? whole + '.' + frac : whole;
}

export class Client {
	readonly url: string;
	private lines = new Map<string, Promise<unknown>>(); // one send at a time per key, so nonces never collide
	constructor(url: string) { this.url = url.replace(/\/+$/, ''); }

	async get<T = any>(path: string): Promise<T> {
		const r = await fetch(this.url + path, { signal: AbortSignal.timeout(15_000) });
		const d = (await r.json().catch(() => ({}))) as any;
		if (!r.ok) throw new Error(d.error ?? `The node answered ${r.status}`);
		return d;
	}
	info() { return this.get('/'); }
	account(address: string) { return this.get('/account/' + address); }
	assets() { return this.get<Record<string, { symbol: string; name: string; decimals: number; issuer: string; supply: number }>>('/assets'); }

	/** Sign one transaction with `key` without sending it. `payer` names another account that will pay the fee:
	    hand the result to that payer to add its signature (`sponsor`), then `submit` it. */
	async prepare(key: Key, type: string, data: Record<string, unknown>, opts: { payer?: string; tip?: number; max?: number } = {}): Promise<Tx> {
		const [info, acct] = await Promise.all([this.info(), this.account(key.address)]);
		return signAs(key, acct, { chain: info.chain, from: key.address, nonce: acct.nextNonce, type, data, ...(opts.tip ? { tip: opts.tip } : {}), ...(opts.max ? { max: opts.max } : {}), ...(opts.payer ? { payer: opts.payer } : {}) });
	}
	/** As one of several keys an account needs: agree to exactly this transaction. */
	static async cosign(key: Key, tx: Tx): Promise<Tx> {
		return { ...tx, cosigs: [...(tx.cosigs ?? []), { key: key.address, sig: await sign(key.secret!, txMessage(tx)) }] };
	}
	/** the address behind a name (without the @), or null */
	async whoIs(name: string): Promise<string | null> {
		try { return (await this.get('/name/' + encodeURIComponent(name.replace(/^@/, '').toLowerCase()))).address; } catch { return null; }
	}
	/** As the payer: agree to pay a transaction's fee. Check what it does first: you pay for whatever it is. */
	static sponsor(payer: Key, tx: Tx): Promise<Tx> {
		if (tx.payer !== payer.address) throw new Error('this transaction does not name that payer');
		return signPayer(payer.secret, tx);
	}
	/** Try a signed transaction without sending it: { ok, fee, gasUsed?, failed? (ran but failed), refused? (invalid) }. */
	async simulate(tx: Tx): Promise<{ ok: boolean; id?: string; fee?: number; gasUsed?: number; failed?: string; refused?: string }> {
		const r = await fetch(this.url + '/simulate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }), signal: AbortSignal.timeout(15_000) });
		return r.json();
	}
	/** Send a signed transaction. With `wait` it returns once the transaction is in a block. Returns its id. */
	async submit(tx: Tx, wait = true): Promise<string> {
		const r = await fetch(this.url + '/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx }), signal: AbortSignal.timeout(15_000) });
		const d = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
		if (!r.ok) throw new Error(d.error ?? `The node answered ${r.status}`);
		for (let i = 0; wait && i < 150; i++) {
			if ((await this.account(tx.from)).nonce >= tx.nonce) return d.id as string;
			await new Promise((ok) => setTimeout(ok, 200));
		}
		if (wait) throw new Error('The transaction was accepted but is not in a block yet');
		return d.id as string;
	}

	/** Sign one transaction with `key` and send it. With `wait` (the default) it returns once the transaction is in a block.
	    `payer` (a key you also hold) pays the fee instead of `key`. `tip` (shards on top of the fee) goes first while blocks
	    are full; `max` is the most fee it may cost (above it, it waits): see `GET /fees`. Returns the transaction's id.
	    Throws with the node's reason when it is refused. */
	send(key: Key, type: string, data: Record<string, unknown>, wait = true, opts: { payer?: Key; tip?: number; max?: number } = {}): Promise<string> {
		const job = async () => {
			let tx = await this.prepare(key, type, data, { payer: opts.payer?.address, tip: opts.tip, max: opts.max });
			if (opts.payer) tx = await Client.sponsor(opts.payer, tx);
			return this.submit(tx, wait);
		};
		const run = (this.lines.get(key.address) ?? Promise.resolve()).then(job, job);
		this.lines.set(key.address, run.catch(() => {}));
		return run;
	}
	/** the id a new token gets: it comes from the id of the transaction that created it */
	static tokenId(txId: string) { return 'a' + txId.slice(0, 16); }
}
