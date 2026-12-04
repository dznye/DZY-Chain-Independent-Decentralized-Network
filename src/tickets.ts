/* A node's ticket book and random chain (the raffle chain, RAFFLE-CHAIN.md 0). Everything here is made from ONE node secret
   that lives only on the node's own machine. It is not an account key: it can sign blocks for the stake its owner registered
   (node.register) and nothing else. It holds no coin and can move none.

   Ticket book: sets of SET one-time hash keys (wots.ts, quantum safe), each set named by one fingerprint (a small Merkle tree
   of its keys). Block number i of this book is signed with one key of set i, and names set i+1's fingerprint, so the chain
   always knows the next set. Why a set and not one key: when two branches of the chain compete, an honest node may have to
   make block i on each; with a set it signs each with a different key, so no one-time key is ever used twice.

   Random chain: link k = SHA-256 applied (BOOK - k) times to a base made from the secret. The top (link 0) goes on the chain
   with node.register; block i reveals link i+1, which anyone checks hashes to the link before. Nobody, not even the node, can
   choose a link: they are all fixed by the top it registered. The chain folds every reveal into its own random value
   (rnd), which seeds the raffle: no Bitcoin, no other chain. */
import { sha256 } from './btc.ts';
import { wotsKey, wotsSign } from './wots.ts';

/** blocks one book can sign. A node that uses them all moves to a new book (node.move) */
export const BOOK = 1 << 20;
const CHECK_EVERY = 1024;
const utf8 = (t: string) => new TextEncoder().encode(t);
const hexOf = (b: Uint8Array) => { let h = ''; for (const x of b) h += x.toString(16).padStart(2, '0'); return h; };
const bytesOf = (h: string) => Uint8Array.from({ length: h.length / 2 }, (_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16));
const cat = (...l: Uint8Array[]) => { const o = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of l) { o.set(x, at); at += x.length; } return o; };

/** one step down the random chain: the hash of a link (both 64 hex digits) */
export const linkUp = (link: string) => hexOf(sha256(bytesOf(link)));
/** does `reveal` sit directly under `top` in a random chain? */
export const revealFits = (reveal: unknown, top: string) => typeof reveal === 'string' && /^[0-9a-f]{64}$/.test(reveal) && linkUp(reveal) === top;
/** the chain's random value after folding in one reveal */
export const fold = (rnd: string, reveal: string) => hexOf(sha256(cat(utf8('dzy-rnd'), bytesOf(rnd), bytesOf(reveal))));

/** What a block signs with its ticket: the block's header message (which names the next ticket and the reveal) */
export const ticketMessage = (header: string) => 'dzy-ticket:' + header;

/** keys in one ticket set, and the depth of its tree */
export const SET = 16, SET_DEPTH = 4;
const pair = (a: string, b: string) => hexOf(sha256(cat(utf8('dzy-set'), bytesOf(a), bytesOf(b))));
/** the fingerprint a key's root and its path lead to (the set's fingerprint, if the path is right) */
export function setUp(leafRoot: string, leaf: unknown, path: unknown): string {
	if (!Number.isSafeInteger(leaf) || (leaf as number) < 0 || (leaf as number) >= SET) return '';
	if (!Array.isArray(path) || path.length !== SET_DEPTH || !path.every((h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))) return '';
	let x = leafRoot, at = leaf as number;
	for (const h of path as string[]) { x = at % 2 ? pair(h, x) : pair(x, h); at >>= 1; }
	return x;
}

/** A node's book, from its secret (64 hex digits). Keep the secret on the node's machine only. */
export class TicketBook {
	private readonly secret: Uint8Array;
	private readonly checks: string[] = []; // link at every CHECK_EVERY-th place from the bottom
	readonly seed: string; // the top of the random chain (link 0): goes in node.register
	readonly size: number;
	/** `size`: blocks this book can sign (tests use small books). `saved`: its checkpoints from `saved()` of an earlier start on
	    this same machine, so a restart costs at most CHECK_EVERY hashes instead of `size` (a host that restarts often, such as
	    Cloudflare, keeps them in its storage). Saved checkpoints that do not fit this secret are ignored. */
	constructor(secretHex: string, size: number = BOOK, saved?: string[]) {
		if (!/^[0-9a-f]{64}$/.test(secretHex)) throw new Error('a node secret is 64 hex digits');
		if (!Number.isSafeInteger(size) || size < 2 || size > BOOK) throw new Error('bad book size');
		this.secret = bytesOf(secretHex); this.size = size;
		const base = hexOf(sha256(cat(utf8('dzy-rand-base'), this.secret))), want = Math.ceil(size / CHECK_EVERY);
		let x: string;
		if (Array.isArray(saved) && saved.length === want && saved[0] === base && saved.every((h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))) {
			this.checks.push(...saved);
			x = saved[want - 1]; for (let n = (want - 1) * CHECK_EVERY; n < size; n++) x = linkUp(x); // only the last stretch
		} else {
			x = base;
			for (let n = 0; n < size; n++) { if (n % CHECK_EVERY === 0) this.checks.push(x); x = linkUp(x); }
		}
		this.seed = x;
	}
	/** the checkpoints to keep for a fast restart (not secret on their own, but useless anywhere else) */
	saved(): string[] { return this.checks.slice(); }
	private readonly sets = new Map<number, string[][]>(); // set i's tree, level by level (leaves first), made when first needed
	private readonly used = new Map<number, Set<number>>(); // keys this book has signed with: never again
	/** key j of set i: its own secret (never leaves the node) */
	private ticketSecret(i: number, j: number) { return hexOf(sha256(cat(utf8('dzy-ticket'), this.secret, utf8(':' + i + ':' + j)))); }
	private tree(i: number): string[][] {
		if (!Number.isSafeInteger(i) || i < 0 || i >= this.size) throw new Error('this book is used up: move the node to a new one');
		let t = this.sets.get(i);
		if (!t) {
			t = [Array.from({ length: SET }, (_, j) => wotsKey(this.ticketSecret(i, j)).root)];
			while (t[t.length - 1].length > 1) { const l = t[t.length - 1], up: string[] = []; for (let k = 0; k < l.length; k += 2) up.push(pair(l[k], l[k + 1])); t.push(up); }
			if (this.sets.size > 64) this.sets.delete(this.sets.keys().next().value as number);
			this.sets.set(i, t);
		}
		return t;
	}
	/** set i's fingerprint: set 0's goes in node.register; each block names the next */
	root(i: number): string { const t = this.tree(i); return t[t.length - 1][0]; }
	/** link k of the random chain (0 is the top) */
	link(k: number): string {
		if (!Number.isSafeInteger(k) || k < 0 || k > this.size) throw new Error('no such link');
		const fromBottom = this.size - k, c = Math.floor(fromBottom / CHECK_EVERY);
		let x = this.checks[c] ?? this.checks[this.checks.length - 1], at = Math.min(c, this.checks.length - 1) * CHECK_EVERY;
		while (at < fromBottom) { x = linkUp(x); at++; }
		return x;
	}
	/** what block number `i` of this book carries before it is signed: the next ticket's root and the reveal */
	next(i: number): { next: string; reveal: string } { return { next: this.root(i + 1), reveal: this.link(i + 1) }; }
	/** sign block number `i` of this book with a key of set i it has never used (one per branch the node builds on). The book
	    marks the key used BEFORE it signs; a node that keeps its book on disk must write that down first too. */
	sign(i: number, header: string): { seed: string; sig: string; leaf: number; path: string[] } {
		const t = this.tree(i), done = this.used.get(i) ?? new Set<number>();
		let j = 0; while (j < SET && done.has(j)) j++;
		if (j === SET) throw new Error(`every key of set ${i} is used: this node made block ${i} on ${SET} branches already`);
		this.onUse?.(i, [...done, j].sort((a, b) => a - b)); // written down BEFORE the signature exists (a node keeps it on disk)
		done.add(j); this.used.set(i, done);
		const path: string[] = []; for (let lv = 0, at = j; lv < SET_DEPTH; lv++, at >>= 1) path.push(t[lv][at ^ 1]);
		return { ...wotsSign(this.ticketSecret(i, j), ticketMessage(header)), leaf: j, path };
	}
	/** called with set i and every key of it used so far, just before a new one signs: a node writes it to disk there */
	onUse?: (i: number, keys: number[]) => void;
	/** the keys of set i already signed with (to keep on disk) */
	usedIn(i: number): number[] { return [...(this.used.get(i) ?? [])].sort((a, b) => a - b); }
	/** set what was signed with before (from disk), so a restarted node never signs with a key again */
	markUsed(i: number, keys: number[]) { const d = this.used.get(i) ?? new Set<number>(); for (const k of keys) d.add(k); this.used.set(i, d); }
}

/* ---------------- the chain's own random value ----------------
   rnd: the running value (every reveal folded in), the period it was last folded in, and its value at the end of each of
   the two periods before. The raffle for period E uses the value at the end of period E-2: fixed before anyone in period
   E-1 makes a block, so nobody can steer the draw they are about to be in. */
export interface Rnd { r: string; e: number; p1: string; p2: string }
/** fold a reveal made in period `e` */
export function foldIn(was: Rnd | undefined, start: string, reveal: string, e: number): Rnd {
	const w = was ?? { r: start, e, p1: start, p2: start };
	const moved = e - w.e, p1 = moved >= 1 ? w.r : w.p1, p2 = moved >= 2 ? w.r : moved === 1 ? w.p1 : w.p2;
	return { r: fold(w.r, reveal), e, p1, p2 };
}
/** the seed for the draw of period `e`: the value as it stood at the end of period e-2 */
export function seedFor(rnd: Rnd, e: number): string {
	if (e - rnd.e >= 2) return rnd.r; // nothing folded since: the end of e-2 is now
	if (e - rnd.e === 1) return rnd.p1;
	return rnd.p2;
}
