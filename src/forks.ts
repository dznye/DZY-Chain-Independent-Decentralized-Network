/* The raffle chain, step 4 (RAFFLE-CHAIN.md 0): which chain is THE chain, without anyone voting.

   Like Bitcoin, every node keeps the blocks it has checked as a tree (branches appear when two makers make a block at once,
   or a slow block arrives late) and follows the best branch:
     1. the longest one (most blocks);
     2. at equal length, the one whose makers were drawn first (the smaller sum of ranks: a backup's block loses to the
        first-drawn maker's);
     3. then the smaller hash, so every node chooses the same.
   A block is final when, on the best branch, at least finalDepth blocks stand on it AND those blocks were made by different
   makers holding more than two thirds of the crew's power, as it stood at the last final block. Depth alone is not enough: a
   node cut off from the others keeps making blocks of its own, and must never make them final; with the power rule it
   cannot, nor can any group with a third of the power or less. The power is counted as of the last final block because on
   a branch of its own a cut-off node sees the others miss their turns and be benched, which would shrink the crew to
   itself. (If nothing has become final for RULES.finalStallMs, the newer block's crew counts: see ledger.ts.) A final block is never undone: the node forgets every branch that does
   not contain it, whatever arrives later.

   Nothing here signs anything or holds a key: a node needs only the blocks. */
import { verifyBlock, weights, type Block } from './block.ts';
import { RULES, type State } from './ledger.ts';
import { commit, seal } from './layer.ts';

interface Entry { block: Block | null; parent: string | null; height: number; ranks: number; state: State; kids: string[] }
export interface Tip { hash: string; height: number; ranks: number }
/** `final`: the blocks that became final with this one, oldest first, each with the state after it (to store) */
export type Added = { added: true; hash: string; best: boolean; reorg: boolean; final: { block: Block; state: State }[] } | { added: false; why: string; hash?: string };

const copy = (s: State): State => { const c = JSON.parse(JSON.stringify(s)) as State; seal(c); return c; };
/** is tip a better than tip b? */
export const better = (a: Tip, b: Tip) => a.height !== b.height ? a.height > b.height : a.ranks !== b.ranks ? a.ranks < b.ranks : a.hash < b.hash;

export class Forks {
	private readonly at = new Map<string, Entry>();
	private finalHash: string;
	private bestHash: string;
	readonly depth: number;
	/** `base`: a state everyone agrees on (the genesis, a final block, or a snapshot of one) */
	constructor(base: State, depth: number = RULES.finalDepth) {
		this.depth = depth;
		this.finalHash = this.bestHash = base.last;
		this.at.set(base.last, { block: null, parent: null, height: base.height, ranks: 0, state: copy(base), kids: [] });
	}
	private tip(hash: string): Tip { const e = this.at.get(hash)!; return { hash, height: e.height, ranks: e.ranks }; }
	best(): Tip { return this.tip(this.bestHash); }
	final(): Tip { return this.tip(this.finalHash); }
	has(hash: string) { return this.at.has(hash); }
	/** the state after a block this node holds (a copy: change it freely) */
	stateOf(hash: string): State | null { const e = this.at.get(hash); return e ? copy(e.state) : null; }
	/** the blocks of the best branch from the final block (exclusive) up to its tip */
	chain(): Block[] { const out: Block[] = []; for (let h = this.bestHash; h !== this.finalHash; h = this.at.get(h)!.parent!) out.push(this.at.get(h)!.block!); return out.reverse(); }
	/** does `hash` lie on the branch that ends at `tip`? */
	private onBranch(hash: string, tip: string) { for (let h: string | null = tip; h !== null; h = this.at.get(h)?.parent ?? null) { if (h === hash) return true; if (h === this.finalHash) return hash === h; } return false; }

	/** Check a block against the state of its parent and keep it. Refused: an unknown parent (the caller keeps it until the
	    parent comes), a block at or below the final height, or one that breaks any rule (verifyBlock). */
	async add(block: Block, now?: number): Promise<Added> {
		if (!block || typeof block !== 'object' || typeof block.prev !== 'string') return { added: false, why: 'bad block' };
		const final = this.at.get(this.finalHash)!;
		if (Number.isSafeInteger(block.height) && block.height <= final.height) return { added: false, why: 'below the final block: never undone' };
		const parent = this.at.get(block.prev);
		if (!parent) return { added: false, why: 'its parent is not here yet' };
		let next: State;
		try { next = commit(await verifyBlock(copy(parent.state), block, now)); } catch (e) { return { added: false, why: (e as Error).message }; }
		const hash = next.last;
		if (this.at.has(hash)) return { added: false, why: 'already here', hash };
		this.at.set(hash, { block, parent: block.prev, height: block.height, ranks: parent.ranks + (block.round ?? 0), state: next, kids: [] });
		parent.kids.push(hash);
		const was = this.bestHash, mine = this.tip(hash);
		if (!better(mine, this.best())) return { added: true, hash, best: false, reorg: false, final: [] };
		this.bestHash = hash;
		const reorg = !this.onBranch(was, hash);
		return { added: true, hash, best: true, reorg, final: this.settle() };
	}

	/** move the final block up to the highest block of the best branch with `depth` blocks on it made by makers holding more
	    than two thirds of the power, and forget every branch that does not contain it */
	private settle(): { block: Block; state: State }[] {
		const path: string[] = []; // the best branch, tip first, down to the final block (exclusive)
		for (let h = this.bestHash; h !== this.finalHash; h = this.at.get(h)!.parent!) path.push(h);
		const makers = new Set<string>(), fin = this.at.get(this.finalHash)!.state, agreed = weights(fin);
		let h: string | null = null;
		// a block signed by the validators' votes (made before the raffle chain's rules, or by validators without a ticket) is
		// final the moment it is made: more than two thirds signed it. The newest such block on the best branch is final here too
		const voted = path.findIndex((x) => !this.at.get(x)!.block!.ticket);
		if (voted >= 0) h = path[voted];
		for (let i = 0; i < (voted >= 0 ? voted : path.length); i++) {
			// blocks above path[i]: path[0..i-1]
			if (i >= this.depth) {
				const here = this.at.get(path[i])!.state, { power, total } = here.time - fin.time > RULES.finalStallMs ? weights(here) : agreed;
				let got = 0; for (const m of makers) got += power[m] ?? 0;
				if (total > 0 && got * 3 > total * 2) { h = path[i]; break; }
			}
			makers.add(this.at.get(path[i])!.block!.proposer);
		}
		if (h === null) return [];
		const done: { block: Block; state: State }[] = []; // from the old final block (exclusive) up to the new one, oldest first
		for (let x = h; x !== this.finalHash; x = this.at.get(x)!.parent!) { const e = this.at.get(x)!; done.push({ block: e.block!, state: e.state }); }
		done.reverse();
		this.finalHash = h;
		const keep = new Set<string>(), walk = [h];
		while (walk.length) { const x = walk.pop()!; keep.add(x); walk.push(...this.at.get(x)!.kids); }
		for (const k of [...this.at.keys()]) if (!keep.has(k)) this.at.delete(k);
		const f = this.at.get(h)!; f.parent = null; f.block = null; // the final block is the new base
		return done;
	}
	/** every block held above the final one, on every branch, lowest first (so each one's parent comes before it) */
	pending(): Block[] { return [...this.at.values()].filter((e) => e.block).sort((a, b) => a.height - b.height).map((e) => e.block!); }
	/** a block this node holds (not yet final), by its hash */
	blockOf(hash: string): Block | null { return this.at.get(hash)?.block ?? null; }
}
