// Every script the website and wallet load must parse: one syntax error stops a whole page (5 Dec 2026: two declarations of
// one name in app.js stopped the wallet). Each module in site/public/js and the extension is checked with node --check.
// Run: node site.parse.test.mjs
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs = ['site/public/js', 'site/public/js/chain', 'extension'], tmp = mkdtempSync(join(tmpdir(), 'dzy-parse-'));
let pass = 0; const bad = [];
for (const d of dirs) {
	let names = []; try { names = readdirSync(d); } catch { continue; }
	for (const f of names.filter((n) => n.endsWith('.js') && statSync(join(d, n)).isFile())) {
		const copy = join(tmp, d.split('/').join('_') + '_' + f.replace(/\.js$/, '.mjs'));
		copyFileSync(join(d, f), copy);
		try { execFileSync(process.execPath, ['--check', copy], { stdio: 'pipe' }); pass++; }
		catch (e) { bad.push(`${d}/${f}: ${String(e.stderr).split('\n').find((l) => /Error/.test(l)) ?? 'does not parse'}`); }
	}
}
// and every element app.js wires up when it loads ($('#x').addEventListener) is on the wallet's pages: one missing stops the
// script there, and the wallet with it
{
	const js = readFileSync('site/public/js/app.js', 'utf8'), ids = [...new Set([...js.matchAll(/^\$\('#([\w-]+)'\)\.addEventListener/gm)].map((m) => m[1]))];
	for (const page of ['site/public/app.html', 'site/public/allyra.html']) {
		const html = readFileSync(page, 'utf8'), missing = ids.filter((id) => !html.includes(`id="${id}"`));
		if (missing.length) bad.push(`${page} lacks what app.js wires up at load: ${missing.map((m) => '#' + m).join(', ')}`); else pass++;
		// an id used twice: the script finds only the first, so the other part's messages and lists show in the wrong place
		// (6 Dec 2026: streams, launches, gift claims and the wallets vault each wrote into another part's element). The
		// logo's gradient (mkf) repeats on purpose: the same picture each time.
		const seen = new Set(), twice = new Set();
		for (const m of html.matchAll(/\sid="([^"]+)"/g)) { if (seen.has(m[1]) && m[1] !== 'mkf') twice.add(m[1]); seen.add(m[1]); }
		if (twice.size) bad.push(`${page} has ids used twice: ${[...twice].map((m) => '#' + m).join(', ')}`); else pass++;
	}
}
for (const b of bad) console.log('FAIL', b);
console.log(`\n${pass} scripts parse, ${bad.length} do not`); if (bad.length) process.exitCode = 1;
