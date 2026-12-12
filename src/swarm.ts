/* The swarm (RAFFLE-CHAIN.md): how licensed nodes run the chain together, with nobody in charge.

   Every node, maker or not, does the same few things, like a satellite in a constellation:
     - it keeps every branch it has checked (forks.ts) and follows the best one; only FINAL blocks go to its disk, so nothing it
       stores is ever undone;
     - it passes on every new block and transaction it accepts to its peers (gossip), and asks a peer for any block whose
       parent it is missing;
     - it watches: two blocks by one node on the same parent are reported (ticket.evidence), and that node loses its stake.
   A licensed node (one whose owner signed node.register for its keys) also makes blocks: when the draw names it for the next
   block at rank r, it waits rankWaitMs x r, then makes the block from the transactions waiting, signed by its ticket book.
   Before it signs, it writes down the block it builds on, so it never makes two blocks on one parent, even after a restart.
   It also keeps the blocks not final yet and the transactions waiting (saveNote, restore): a node that restarts (the host
   moved it, or new code was deployed) carries on from where it was. Without that (live, 5 Dec 2026) every restart made each
   node build its next block again on a fresh branch, each time with another of its one-time keys, until it had none left.
   While blocks wait to become final, makers keep making small blocks (heartbeatMs), so a payment is final in seconds, not
   whenever the next payment comes.

   Nothing here holds an account key. The transport (HTTP between nodes, or anything else) is the host's: SwarmIO. */
import { blockHash, choose, produceBlock, proposerFor, type Block } from './block.ts';
import { Forks } from './forks.ts';
import { maxTx, roomOf } from './heart.ts';
import { applyTx, nonceOf, raffleOn, regLive, RULES, type State, type Tx } from './ledger.ts';
import { seal } from './layer.ts';
import { sleepOn, SLEEP } from './sun.ts';
import type { TicketBook } from './tickets.ts';

export type SwarmMsg = { kind: 'block'; block: Block } | { kind: 'tx'; tx: Tx };
export interface SwarmIO {
	now(): number;
	/** the other nodes to talk to (their addresses) */
	peers(): string[];
	/** send and forget */
	send(peer: string, msg: SwarmMsg): void;
	/** ask a peer for a block by its hash (null: it does not have it, or does not answer) */
	fetch(peer: string, hash: string): Promise<Block | null>;
	/** a block that became final, with the state after it, in order: keep it for good */
	storeFinal(block: Block, state: State): void;
	/** small notes that survive a restart (which blocks this node built on) */
	noteGet?(key: string): string | null;
	noteSet?(key: string, value: string): void;
	/** forget the notes from `from` up to (not with) `below` (optional: the notes then simply stay) */
	noteDrop?(from: string, below: string): void;
	/** two different blocks by one node on the same parent: the host sends ticket.evidence */
	report?(a: Block, b: Block): void;
}
export interface SwarmOptions { depth?: number; heartbeatMs?: number; idleMs?: number; maxRank?: number; poolMax?: number; backupWaitMs?: number }

/** Node housekeeping that is never in a hurry (check-ins, Bitcoin headers, price readings): it rides in the next block,
    and never sets off the quick blocks that make a payment final in seconds. Each set off about 12 blocks before
    (5 Dec 2026), and with several nodes doing it the chain made a block every few seconds all day. */
export const QUIET = new Set(['node.checkin', 'sun.btc', 'x.price']);
const urgent = (t: Tx) => !QUIET.has(t.type);
/** the note that holds the block this node made on `parent` (at `height`): ordered by height, so the old ones go by a range */
/** the note that keeps the blocks not final yet and the transactions waiting (one note: it is written whole) */
const PENDING = 'swarm-pending';
const builtKey = (height: number, parent: string) => `built:${String(height).padStart(12, '0')}:${parent}`;
const copy = (s: State): State => { const c = JSON.parse(JSON.stringify(s)) as State; seal(c); return c; };

export class Swarm {
	readonly forks: Forks;
	private readonly io: SwarmIO;
	private me: { address: string; book: TicketBook } | null;
	private readonly chain: string;
	private readonly heartbeatMs: number; private readonly idleMs: number; private readonly maxRank: number; private readonly poolMax: number; private readonly backupWaitMs: number;
	private prunedAt = 0;
	private workSeen: { parent: string; at: number } | null = null; // when this node first saw transactions waiting on this tip
	private readonly pool = new Map<string, Tx>(); // waiting transactions, by sender:nonce
	private readonly held = new Map<string, Block[]>(); // blocks waiting for their parent, by the parent's hash
	private readonly seen = new Set<string>(); // blocks already handled (by hash)
	private readonly byParent = new Map<string, Map<string, { hash: string; block: Block }>>(); // parent -> maker -> its block there
	private readonly made = new Map<string, number>(); // parents this node built on, and their heights
	private cache: { hash: string; state: State } | null = null;
	/** blocks made by this node, and blocks it switched branch for (for anyone who watches) */
	stats: { made: number; added: number; reorgs: number; reported: number; error?: string } = { made: 0, added: 0, reorgs: 0, reported: 0 };
	private dirty = false; private savedAt = 0; private saved = '';

	constructor(base: State, io: SwarmIO, me?: { address: string; book: TicketBook } | null, o: SwarmOptions = {}) {
		this.forks = new Forks(base, o.depth ?? RULES.finalDepth);
		this.io = io; this.me = me ?? null; this.chain = base.chain;
		this.heartbeatMs = o.heartbeatMs ?? 2_000; this.idleMs = o.idleMs ?? 0; this.maxRank = o.maxRank ?? 8; this.poolMax = o.poolMax ?? 5_000; this.backupWaitMs = o.backupWaitMs ?? 0; // off unless asked (standby.test.mjs asks for 5 s): proven in simulation, not yet on real nodes
	}
	/** the state at the best branch's tip (do not change it: ask stateNow() for a copy to change) */
	best(): State { const h = this.forks.best().hash; if (this.cache?.hash !== h) this.cache = { hash: h, state: this.forks.stateOf(h)! }; return this.cache.state; }
	stateNow(): State { return copy(this.best()); }
	waiting(): Tx[] { return [...this.pool.values()]; }
	/** something is in a hurry: a payment waits, or a block holding one is not final yet (look again within seconds) */
	busy(): boolean { const s = this.best(); return this.open(s).some(urgent) || this.forks.chain().some((b) => b.txs.some(urgent)); }
	/** how long a resting chain goes between blocks: the Sun sleeps 5 minutes when it may (sun.ts SLEEP), else 1 */
	private idleFor(s: State) { return this.idleMs || (sleepOn(s) ? SLEEP.idleMinutes * 60_000 : 60_000); }
	/** does this node make blocks (is it licensed)? */
	get maker(): string | null { return this.me?.address ?? null; }
	/** a node licensed after it started: it makes blocks from now on */
	setMaker(me: { address: string; book: TicketBook }) { this.me = me; }

	async receive(msg: SwarmMsg, from?: string): Promise<void> {
		if (msg?.kind === 'block') await this.onBlock(msg.block, from);
		else if (msg?.kind === 'tx') await this.onTx(msg.tx, from);
	}

	/** a block from a peer, or made here */
	async onBlock(block: Block, from?: string, depth = 0): Promise<boolean> {
		if (!block || typeof block !== 'object' || typeof block.prev !== 'string') return false;
		let hash: string; try { hash = await blockHash(this.chain, block); } catch { return false; }
		if (this.seen.has(hash) || this.forks.has(hash)) return false;
		this.watch(block, hash);
		const r = await this.forks.add(block, this.io.now());
		if (!r.added) {
			if (/parent is not here/.test(r.why) && depth < 64) {
				const list = this.held.get(block.prev) ?? []; if (!list.some((b) => b === block)) list.push(block); this.held.set(block.prev, list);
				const ask = from ?? this.io.peers()[0];
				if (ask) { const p = await this.io.fetch(ask, block.prev).catch(() => null); if (p) await this.onBlock(p, ask, depth + 1); }
			} else this.remember(hash);
			return false;
		}
		this.remember(hash); this.stats.added++; if (r.reorg) this.stats.reorgs++;
		for (const p of this.io.peers()) if (p !== from) this.io.send(p, { kind: 'block', block });
		for (const f of r.final) this.io.storeFinal(f.block, f.state);
		if (r.final.length) {
			const last = r.final[r.final.length - 1].state;
			this.tidyPool(last);
			// a parent below the final height can never be built on again: its "built" note is not needed any more
			this.io.noteDrop?.(builtKey(0, ''), builtKey(last.height, ''));
			for (const [p, h] of this.made) if (h < last.height) this.made.delete(p);
		}
		const kids = this.held.get(hash); if (kids) { this.held.delete(hash); for (const k of kids) await this.onBlock(k, from, depth + 1); }
		this.dirty = true; if (depth === 0) this.saveNote();
		return true;
	}
	private remember(hash: string) { this.seen.add(hash); if (this.seen.size > 20_000) { const keep = [...this.seen].slice(-10_000); this.seen.clear(); for (const h of keep) this.seen.add(h); } }
	/** two different ticket-signed blocks by one node on the same parent: report it */
	private watch(block: Block, hash: string) {
		if (!block.ticket) return;
		const m = this.byParent.get(block.prev) ?? new Map<string, { hash: string; block: Block }>();
		const was = m.get(block.proposer);
		if (was && was.hash !== hash) { this.stats.reported++; this.io.report?.(was.block, block); return; }
		m.set(block.proposer, { hash, block }); this.byParent.set(block.prev, m);
		if (this.byParent.size > 4_096) this.byParent.delete(this.byParent.keys().next().value as string);
	}

	/** a transaction: kept and passed on when it fits the best branch now */
	async onTx(tx: Tx, from?: string): Promise<string | null> {
		if (!tx || typeof tx !== 'object' || typeof tx.from !== 'string' || !Number.isSafeInteger(tx.nonce)) return null;
		const key = tx.from + ':' + tx.nonce;
		if (this.pool.has(key)) return null;
		if (this.pool.size >= this.poolMax) return null;
		// it must fit after this sender's earlier waiting ones, on the best branch as it is now
		const s = this.stateNow(), mine = [...this.pool.values()].filter((t) => t.from === tx.from && t.nonce < tx.nonce && t.nonce > nonceOf(s, t.from)).sort((a, b) => a.nonce - b.nonce);
		try { for (const t of mine) await applyTx(s, t, Math.max(this.io.now(), s.time), s.validators[0] ?? ''); await applyTx(s, tx, Math.max(this.io.now(), s.time), s.validators[0] ?? ''); } catch (e) {
			// one of this sender's waiting transactions may be stuck for good (it blocks every later one): drop it, and say so
			if (mine.length && !/nonce must be/.test((e as Error).message) && (await this.prune()) > 0 && !from) throw new Error('an earlier transaction of yours was stuck and has been dropped: ask for your next nonce again and send this once more');
			// a later one of the sender's, arrived before an earlier one (they travel by different paths): it waits for it here (up to
			// 64 ahead; a block takes only what fits, in order). Anything else wrong is refused
			const need = /nonce must be (\d+)/.exec((e as Error).message), gap = need ? tx.nonce - Number(need[1]) : 0;
			if (!(gap > 0 && gap <= 64)) { if (!from) throw e; return null; }
		}
		this.pool.set(key, tx);
		// passed on: one it was sent first goes to every peer; one a peer passed on goes further only when urgent (a payment). The
		// sender reaches all its own peers already, so passing on a node's check-ins and prices again only tripled the traffic
		if (!from || urgent(tx)) for (const p of this.io.peers()) if (p !== from) this.io.send(p, { kind: 'tx', tx });
		this.dirty = true; if (urgent(tx)) this.saveNote(); // (a quiet one is kept with the next block's note: peers hold it too)
		return key;
	}
	/** A waiting transaction that can never be applied (two nodes both posted the same duty, such as Bitcoin headers: the one
	    that lost can never go in) would block every later transaction of its sender for ever, since nonces go in order. Drop
	    those: walk each sender's waiting ones from the best branch's nonce, and drop the first that fails for any reason but a
	    nonce gap (and the ones after it, which depended on it). Returns how many were dropped. */
	async prune(): Promise<number> {
		const s = this.stateNow(), by = new Map<string, Tx[]>();
		for (const t of this.pool.values()) if (t.nonce > nonceOf(s, t.from)) (by.get(t.from) ?? by.set(t.from, []).get(t.from)!).push(t);
		let dropped = 0;
		for (const [, list] of by) {
			list.sort((a, b) => a.nonce - b.nonce);
			for (let i = 0; i < list.length; i++) {
				try { await applyTx(s, list[i], Math.max(this.io.now(), s.time), s.validators[0] ?? ''); } catch (e) {
					if (/nonce must be/.test((e as Error).message)) break; // waiting for an earlier one: leave it
					for (const t of list.slice(i)) { this.pool.delete(t.from + ':' + t.nonce); dropped++; }
					break;
				}
			}
		}
		return dropped;
	}
	/** Keep the blocks not final yet (every branch) and the transactions waiting, at most every 2 s unless `now` (the host
	    calls it with now = true when it is about to rest). What a crash loses in between, the peers still hold. */
	saveNote(now = false) {
		if (!this.dirty || !this.io.noteSet || (!now && this.io.now() - this.savedAt < 2_000)) return;
		this.dirty = false; this.savedAt = this.io.now();
		const note = JSON.stringify({ blocks: this.forks.pending(), txs: [...this.pool.values()] });
		if (note === this.saved) return; // nothing new: no write (a free plan rations the rows written)
		this.saved = note; this.io.noteSet(PENDING, note);
	}
	/** After a restart: take back the blocks not final yet and the transactions that waited (each checked again, as if new). */
	async restore(): Promise<{ blocks: number; txs: number }> {
		let kept: { blocks?: Block[]; txs?: Tx[] } | null = null;
		try { kept = JSON.parse(this.io.noteGet?.(PENDING) ?? 'null'); } catch { kept = null; }
		let blocks = 0, txs = 0;
		for (const b of Array.isArray(kept?.blocks) ? kept!.blocks : []) {
			let hash: string; try { hash = await blockHash(this.chain, b); } catch { continue; }
			if (this.forks.has(hash)) continue;
			const r = await this.forks.add(b, this.io.now()); // lowest first: each one's parent is back before it
			if (r.added) { blocks++; this.remember(hash); this.watch(b, hash); for (const f of r.final) this.io.storeFinal(f.block, f.state); }
		}
		const fin = this.forks.stateOf(this.forks.final().hash)!; // a transaction waits until it is final (tidyPool)
		for (const t of Array.isArray(kept?.txs) ? kept!.txs : []) {
			if (!t || typeof t.from !== 'string' || !Number.isSafeInteger(t.nonce) || t.nonce <= nonceOf(fin, t.from)) continue;
			if (this.pool.size < this.poolMax) { this.pool.set(t.from + ':' + t.nonce, t); txs++; }
		}
		// the parents this node built on, again (a restart must never let it build a second block on one of them)
		for (const b of this.forks.pending()) if (this.me && b.proposer === this.me.address) this.made.set(b.prev, b.height - 1);
		return { blocks, txs };
	}
	/** drop what the best branch already holds */
	/** A transaction waits here until it is FINAL, not merely in a block: the block holding it may lose to a better branch that
	    does not, and then it must still be here to go into the next block. (A block takes only what fits its branch.) */
	private tidyPool(final: State) { for (const [k, t] of this.pool) if (nonceOf(final, t.from) >= t.nonce) this.pool.delete(k); }
	/** waiting ones the best branch does not hold yet */
	private open(s: State): Tx[] { return [...this.pool.values()].filter((t) => t.nonce > nonceOf(s, t.from)); }

	/** When this node may make the next block on the best branch (a clock time), and at which rank; null: not its place.
	    There is a reason to make a block: transactions waiting (from when this node saw them), a block holding one not final
	    yet (heartbeatMs after the last), or the chain resting long enough (idle). Rank 0 makes it then; the backup at rank r
	    waits r x rankWaitMs MORE, counted from that reason, so it makes the block only if the ones before it did not. (The
	    rules ask only for r x rankWaitMs after the last block, which on a resting chain is long past: counted from there,
	    every drawn node made a block at the same moment, 5 Dec 2026.) Empty blocks are not settled by more blocks: else the
	    blocks made to settle would themselves wait to be settled, for ever. */
	private turn(s: State, now: number): { rank: number; at: number } | null {
		if (!this.me) return null;
		const h = s.height + 1, me = this.me.address;
		if (!raffleOn(s, h) || !regLive(s, me) || this.made.has(s.last)) return null;
		let rank = -1; for (let r = 0; r <= this.maxRank; r++) if (proposerFor(s, h, r) === me) { rank = r; break; }
		if (rank < 0) return null;
		const pending = this.open(s).some(urgent), unsettled = this.forks.chain().some((b) => b.txs.some(urgent));
		if (pending && this.workSeen?.parent !== s.last) this.workSeen = { parent: s.last, at: now };
		const reason = pending ? Math.max(this.workSeen!.at, s.time) : unsettled ? s.time + this.heartbeatMs : s.time + this.idleFor(s);
		return { rank, at: Math.max(s.time + rank * RULES.rankWaitMs, reason + rank * Math.max(RULES.rankWaitMs, this.backupWaitMs)) };
	}
	/** how long until this node may have a block to make (null: nothing to make here now): the host wakes it then */
	dueIn(now = this.io.now()): number | null { const t = this.turn(this.best(), now); return t ? Math.max(0, t.at - now) : null; }

	/** A licensed node's turn: make the next block when it is drawn for it and its rank's wait is over. Returns the block made. */
	async tick(): Promise<Block | null> {
		if (this.pool.size && this.io.now() - this.prunedAt > 15_000) { this.prunedAt = this.io.now(); await this.prune(); }
		if (!this.me) return null;
		const s = this.best(), now = this.io.now(), me = this.me.address, parent = s.last;
		const turn = this.turn(s, now);
		if (!turn || now < turn.at) return null;
		// (read only when its turn has come) a block this node made on this parent before (kept on disk before it was sent): send that very block again, never a new one
		const kept = this.io.noteGet?.(builtKey(s.height, parent)) ?? this.io.noteGet?.('built:' + parent); // (the second: kept before 5 Dec 2026)
		if (kept) { this.made.set(parent, s.height); try { const b = JSON.parse(kept) as Block; if (!this.forks.has(await blockHash(this.chain, b))) await this.onBlock(b); } catch { /* unreadable: never a second block all the same */ } return null; }
		const rank = turn.rank;
		const work = copy(s), txs = choose(this.open(s).sort((a, b) => (a.from === b.from ? a.nonce - b.nonce : 0)), maxTx(work), roomOf(work));
		let block: Block;
		try { block = (await produceBlock(work, txs, Math.max(now, s.time), { address: me, secret: '' }, rank, true, this.me.book)).block; } catch (e) {
			this.stats.error = (e as Error).message; return null; // nothing was sent: the next look tries again
		}
		delete this.stats.error;
		// Kept on disk BEFORE it is sent: a node that restarts sends this same block again and never makes a second one on this
		// parent. (A block signed but not yet kept was never sent, so making another after a crash is no double block.)
		this.made.set(parent, s.height); this.io.noteSet?.(builtKey(s.height, parent), JSON.stringify(block));
		this.stats.made++;
		await this.onBlock(block);
		return block;
	}
}
