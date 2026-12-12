// The live chain is the one whose genesis file is in chain/launch: a relaunch leaves exactly one *.genesis.json there
// (the old one is removed when the new one is written). Every tool that needs the live chain's genesis reads it from here.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
/** { name, path, chain, hash, sun } of the one genesis file in chain/launch; null if there is none; throws if there are several */
export function liveGenesis() {
	if (!existsSync(dir)) return null;
	const files = readdirSync(dir).filter((f) => f.endsWith('.genesis.json'));
	if (files.length > 1) throw new Error(`chain/launch holds ${files.length} genesis files (${files.join(', ')}): a relaunch leaves exactly one`);
	if (!files.length) return null;
	const path = dir + files[0], g = JSON.parse(readFileSync(path, 'utf8'));
	return { name: files[0], path, chain: g.sun.chain, hash: g.hash, sun: g.sun };
}
