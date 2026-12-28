/**
 * Resolves an esbuild installation from the repository's node_modules (pnpm store if esbuild is
 * only present as a transitive dependency).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export function loadEsbuild(repoRoot) {
	const require = createRequire(path.join(repoRoot, 'package.json'));
	try {
		return require('esbuild');
	} catch {
		// Fall through to the pnpm store.
	}
	const pnpmDir = path.join(repoRoot, 'node_modules', '.pnpm');
	const candidates = fs.readdirSync(pnpmDir)
		.filter(name => /^esbuild@\d/.test(name))
		.sort((a, b) => {
			const pa = a.slice('esbuild@'.length).split('.').map(Number);
			const pb = b.slice('esbuild@'.length).split('.').map(Number);
			for (let i = 0; i < 3; i++) {
				if ((pa[i] || 0) !== (pb[i] || 0)) {
					return (pb[i] || 0) - (pa[i] || 0);
				}
			}
			return 0;
		});
	for (const name of candidates) {
		const candidate = path.join(pnpmDir, name, 'node_modules', 'esbuild');
		if (fs.existsSync(path.join(candidate, 'package.json'))) {
			return createRequire(path.join(repoRoot, 'package.json'))(candidate);
		}
	}
	throw new Error('esbuild not found in node_modules');
}
