/**
 * Builds the Terminal fork's @xterm/addon-image bundle (Sixel + Kitty graphics, no iTerm2 IIP).
 *
 * The upstream addon package in node_modules is used as the source base; only the files under
 * vsterm/addon-image/src overlay it. Since the package only ships the webpack bundle and its
 * source map, the sources (addon, Sixel decoder, WASM wrappers) are first extracted from the
 * source map's sourcesContent. The resulting AMD bundle is written to
 * vsterm/addon-image/dist/addon-image.js and installed into
 * node_modules/@xterm/addon-image/lib/addon-image.js so the dev build picks it up. The packager
 * (vsterm/package.mjs) ships vsterm/addon-image/dist/addon-image.js in the app's node_modules.
 *
 * Usage: node vsterm/addon-image/build.mjs [--no-install]
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadEsbuild } from '../xterm/esbuild.mjs';

const EXPECTED_ADDON_VERSION = '0.10.0-beta.332';

const addonDir = import.meta.dirname;
const repoRoot = path.resolve(addonDir, '..', '..');
const addonPackageDir = path.join(repoRoot, 'node_modules', '@xterm', 'addon-image');
const addonPackageJson = JSON.parse(fs.readFileSync(path.join(addonPackageDir, 'package.json'), 'utf8'));
if (addonPackageJson.version !== EXPECTED_ADDON_VERSION) {
	console.error(`[addon-image] ERROR: addon-image version ${addonPackageJson.version} is not the expected ${EXPECTED_ADDON_VERSION}. The overlay needs to be updated.`);
	process.exit(1);
}

const buildDir = path.join(addonDir, '.build');
const srcDir = path.join(buildDir, 'src');
fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(buildDir, { recursive: true });
// The repository root package.json declares "type": "module". Without a local package.json,
// esbuild would treat the extracted CommonJS packages (sixel, xterm-wasm-parts) as ESM or apply
// Node's ESM-CJS interop (`__toESM(..., 1)`), where `.default` is module.exports instead of the
// `exports.default` class the sources import. Mark the extracted tree as CommonJS so esbuild uses
// the standard bundler interop the upstream webpack build relied on.
fs.writeFileSync(path.join(buildDir, 'package.json'), JSON.stringify({ type: 'commonjs' }) + '\n');

// ---------------------------------------------------------------------------------------------
// Extract upstream sources from the source map shipped in lib/
// ---------------------------------------------------------------------------------------------
const sourceMap = JSON.parse(fs.readFileSync(path.join(addonPackageDir, 'lib', 'addon-image.js.map'), 'utf8'));
for (let i = 0; i < sourceMap.sources.length; i++) {
	const source = sourceMap.sources[i];
	const content = sourceMap.sourcesContent?.[i];
	let rel;
	if (source.includes('/./src/')) {
		rel = path.join('src', source.slice(source.indexOf('/./src/') + '/./src/'.length));
	} else if (source.includes('/../src/')) {
		rel = path.join('src', source.slice(source.indexOf('/../src/') + '/../src/'.length));
	} else if (source.includes('/../node_modules/')) {
		rel = path.join('node_modules', source.slice(source.indexOf('/../node_modules/') + '/../node_modules/'.length));
	} else if (source.includes('/javascript/node_modules/')) {
		rel = path.join('node_modules', source.slice(source.indexOf('/javascript/node_modules/') + '/javascript/node_modules/'.length));
	} else {
		// webpack bootstrap/universal module wrapper, not needed for the esbuild bundle.
		continue;
	}
	if (typeof content !== 'string') {
		console.error(`[addon-image] ERROR: missing sourcesContent for ${source}`);
		process.exit(1);
	}
	const target = path.join(buildDir, rel);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, content);
}

// The extracted packages have no package.json/manifest of their own; add minimal ones so Node
// resolution inside esbuild can find them.
const stubPackages = {
	sixel: { name: 'sixel', version: '0.16.0', main: 'lib/Colors.js' },
	'xterm-wasm-parts': { name: 'xterm-wasm-parts', version: '0.4.1' },
	'inwasm-runtime': { name: 'inwasm-runtime', version: '0.0.0', main: 'lib/index.cjs' },
};
for (const [name, pkg] of Object.entries(stubPackages)) {
	const pkgDir = path.join(buildDir, 'node_modules', name);
	if (fs.existsSync(pkgDir)) {
		fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(pkg) + '\n');
	}
}

// Overlay the fork's modified sources.
fs.cpSync(path.join(addonDir, 'src'), srcDir, { recursive: true });

// ---------------------------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------------------------
function resolveFile(base) {
	for (const candidate of [base, `${base}.ts`, `${base}.js`, path.join(base, 'index.ts'), path.join(base, 'index.js')]) {
		if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
			return candidate;
		}
	}
	return undefined;
}

const resolvePlugin = {
	name: 'addon-image-resolve',
	setup(build) {
		// Private imports from the base repo (e.g. `common/buffer/Constants`).
		build.onResolve({ filter: /^common\// }, args => {
			const resolved = resolveFile(path.join(srcDir, args.path));
			return resolved ? { path: resolved } : undefined;
		});
		// xterm-wasm-parts ships the wasm bytes wrapped as <name>.wasm.js.
		build.onResolve({ filter: /^xterm-wasm-parts\/.*\.wasm$/ }, args => {
			const resolved = path.join(buildDir, 'node_modules', `${args.path}.js`);
			if (!fs.existsSync(resolved)) {
				return { errors: [{ text: `Cannot resolve ${args.path} (expected ${resolved})` }] };
			}
			return { path: resolved };
		});
	}
};

const esbuild = loadEsbuild(repoRoot);
const entry = path.join(srcDir, 'ImageAddon.ts');
const result = await esbuild.build({
	entryPoints: [entry],
	bundle: true,
	write: false,
	format: 'iife',
	globalName: '__image_addon_exports',
	target: 'es2022',
	tsconfigRaw: {
		compilerOptions: {
			target: 'ES2022',
			useDefineForClassFields: false,
		},
	},
	plugins: [resolvePlugin],
	minify: !process.argv.includes('--no-minify'),
	legalComments: 'none',
	define: { 'process.env.NODE_ENV': '"production"' },
	logLevel: 'warning',
});

// Wrap the IIFE in a UMD/AMD factory matching upstream addon-image.js so VS Code's
// AMDModuleImporter (importAMDNodeModule) can load it unchanged.
const bundle = `(function(){${result.outputFiles[0].text}define([],function(){return __image_addon_exports;});})();\n`;

const distDir = path.join(addonDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const distFile = path.join(distDir, 'addon-image.js');
fs.writeFileSync(distFile, bundle);
console.log(`[addon-image] Wrote ${path.relative(repoRoot, distFile)} (${(bundle.length / 1024).toFixed(1)} kB)`);

if (!process.argv.includes('--no-install')) {
	const target = path.join(addonPackageDir, 'lib', 'addon-image.js');
	// Unlink first: the pnpm node_modules file is hardlinked into the store and must not be
	// modified in place.
	fs.rmSync(target, { force: true });
	fs.writeFileSync(target, bundle);
	console.log(`[addon-image] Installed patched bundle to ${path.relative(repoRoot, target)}`);
}
