/**
 * Builds the Terminal fork's xterm.js bundle (DOM renderer with vector custom glyphs).
 *
 * The upstream xterm package in node_modules is used as the source base; only the files under
 * vsterm/xterm/src overlay it. The resulting UMD/AMD bundle is written to vsterm/xterm/dist/xterm.js
 * and installed into node_modules/@xterm/xterm/lib/xterm.js so the dev build picks it up. The
 * packager (vsterm/package.mjs) ships vsterm/xterm/dist/xterm.js in the app's node_modules.
 *
 * Usage: node vsterm/xterm/build.mjs [--no-install]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadEsbuild } from './esbuild.mjs';

const EXPECTED_XTERM_VERSION = '6.1.0-beta.337';

const xtermDir = import.meta.dirname;
const repoRoot = path.resolve(xtermDir, '..', '..');
const xtermPackageDir = path.join(repoRoot, 'node_modules', '@xterm', 'xterm');
const xtermPackageJson = JSON.parse(fs.readFileSync(path.join(xtermPackageDir, 'package.json'), 'utf8'));
if (xtermPackageJson.version !== EXPECTED_XTERM_VERSION) {
	console.error(`[xterm] ERROR: xterm version ${xtermPackageJson.version} is not the expected ${EXPECTED_XTERM_VERSION}. The DOM renderer overlay needs to be updated.`);
	process.exit(1);
}

const buildDir = path.join(xtermDir, '.build');
const srcDir = path.join(buildDir, 'src');
fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(buildDir, { recursive: true });
fs.cpSync(path.join(xtermPackageDir, 'src'), srcDir, { recursive: true });
fs.cpSync(path.join(xtermDir, 'src'), srcDir, { recursive: true });

const esbuild = loadEsbuild(repoRoot);
const entry = path.join(srcDir, 'browser', 'public', 'Terminal.ts');
const result = await esbuild.build({
	entryPoints: [entry],
	bundle: true,
	write: false,
	format: 'iife',
	globalName: '__xterm_exports',
	target: 'es2022',
	tsconfigRaw: {
		compilerOptions: {
			experimentalDecorators: true,
			useDefineForClassFields: false,
			target: 'ES2022',
		},
	},
	minify: true,
	legalComments: 'none',
	define: { 'process.env.NODE_ENV': '"production"' },
	logLevel: 'warning',
});

// Wrap the IIFE in a UMD/AMD factory matching upstream xterm.js so VS Code's AMDModuleImporter
// (importAMDNodeModule) can load it unchanged.
const bundle = `(function(){${result.outputFiles[0].text}define([],function(){return __xterm_exports;});})();\n`;

const distDir = path.join(xtermDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const distFile = path.join(distDir, 'xterm.js');
fs.writeFileSync(distFile, bundle);
console.log(`[xterm] Wrote ${path.relative(repoRoot, distFile)} (${(bundle.length / 1024).toFixed(1)} kB)`);

if (!process.argv.includes('--no-install')) {
	const target = path.join(xtermPackageDir, 'lib', 'xterm.js');
	// Unlink first: the pnpm node_modules file is hardlinked into the store and must not be
	// modified in place.
	fs.rmSync(target, { force: true });
	fs.writeFileSync(target, bundle);
	console.log(`[xterm] Installed patched bundle to ${path.relative(repoRoot, target)}`);
}
