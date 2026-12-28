/**
 * Assembles the standalone Terminal application for Windows (x64) from the local build output.
 *
 * Layout of the produced folder (classic VS Code Windows layout, no installer):
 *
 *   dist/Terminal/
 *     Terminal.exe                    Electron runtime binary, renamed + branded via rcedit
 *     *.dll, *.pak, locales/, ...     Electron runtime files from .build/electron
 *     resources/app/
 *       out/                          production bundle (out-vscode, without source maps)
 *       product.json                  rebranded product configuration (+ commit/version)
 *       package.json                  app manifest
 *       extensions/                   the built-in extensions a terminal app needs
 *       resources/win32/              app icons
 *       node_modules.asar(.unpacked)/ runtime node modules (xterm.js, node-pty, ...)
 *
 * The runtime node modules and prebuilt native addons (node-pty, spdlog, ...) are taken from a
 * locally installed VS Code of the same release. This machine has no C++ toolchain to rebuild
 * them, and the installed VS Code was built from the exact same commit and Electron version, so
 * its modules are ABI-identical. Override the source with TERMINAL_VSCODE_APP=<.../resources/app>.
 *
 * Usage: node vsterm/package.mjs [--out <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const repoRoot = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const outArgIndex = args.indexOf('--out');
const outDir = outArgIndex !== -1 ? path.resolve(args[outArgIndex + 1]) : path.resolve(repoRoot, '..', 'dist', 'Terminal');
const appDir = path.join(outDir, 'resources', 'app');

function log(msg) {
	console.log(`[package] ${msg}`);
}

function fail(msg) {
	console.error(`[package] ERROR: ${msg}`);
	process.exit(1);
}

function findInstalledVsCodeApp() {
	if (process.env.TERMINAL_VSCODE_APP) {
		return path.resolve(process.env.TERMINAL_VSCODE_APP);
	}
	const base = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code');
	if (!fs.existsSync(base)) {
		fail('Microsoft VS Code installation not found (set TERMINAL_VSCODE_APP to its resources/app folder).');
	}
	const candidates = [];
	for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			const candidate = path.join(base, entry.name, 'resources', 'app');
			if (fs.existsSync(path.join(candidate, 'node_modules.asar'))) {
				candidates.push(candidate);
			}
		}
	}
	const classic = path.join(base, 'resources', 'app');
	if (fs.existsSync(path.join(classic, 'node_modules.asar'))) {
		candidates.push(classic);
	}
	if (candidates.length === 0) {
		fail(`No VS Code app folder with node_modules.asar found under ${base}`);
	}
	return candidates.sort().at(-1);
}

function copyFile(src, dest) {
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(src, dest);
}

function copyDir(src, dest, filter) {
	fs.mkdirSync(dest, { recursive: true });
	fs.cpSync(src, dest, { recursive: true, dereference: true, filter });
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(value, null, '\t') + '\n');
};

// ---------------------------------------------------------------------------------------------
// Preconditions
// ---------------------------------------------------------------------------------------------
function gitRevParse(ref) {
	return spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repoRoot, encoding: 'utf8' }).stdout.trim();
}
// The fork commits sit on top of the upstream VS Code release tag. That release commit is what the
// installed VS Code (source of the prebuilt native modules) was built from, and it is recorded as
// "commit" in product.json.
const upstreamCommit = gitRevParse('1.151.1') || gitRevParse('HEAD');
const repoPkg = readJson(path.join(repoRoot, 'package.json'));
const repoProduct = readJson(path.join(repoRoot, 'product.json'));
if (repoProduct.nameShort !== 'Terminal') {
	fail('product.json is not branded as Terminal.');
}
if (upstreamCommit && repoProduct.commit && repoProduct.commit !== upstreamCommit) {
	fail(`product.json commit ${repoProduct.commit} does not match the upstream commit ${upstreamCommit}.`);
}
const bundleOut = path.join(repoRoot, 'out-vscode');
if (!fs.existsSync(path.join(bundleOut, 'vs', 'workbench', 'workbench.desktop.main.js')) || !fs.existsSync(path.join(bundleOut, 'vs', 'workbench', 'workbench.desktop.main.css'))) {
	fail('out-vscode/ does not contain the production bundle. Run "node build/next/index.ts bundle --minify --nls" first.');
}

const installedApp = findInstalledVsCodeApp();
const installedProduct = readJson(path.join(installedApp, 'product.json'));
if (upstreamCommit && installedProduct.commit !== upstreamCommit) {
	fail(`Installed VS Code (commit ${installedProduct.commit}) does not match the upstream base of this fork (${upstreamCommit}). Its prebuilt node modules would be ABI-incompatible or incomplete.`);
}
log(`Using prebuilt node modules from ${installedApp}`);

const electronDir = path.join(repoRoot, '.build', 'electron');
if (!fs.existsSync(path.join(electronDir, 'Code - OSS.exe'))) {
	fail('.build/electron/Code - OSS.exe missing. Run vsterm/sync-native.mjs / dev setup first.');
}

log('Building patched @xterm/xterm...');
const xtermBuild = spawnSync(process.execPath, [path.join(repoRoot, 'vsterm', 'xterm', 'build.mjs'), '--no-install'], { cwd: repoRoot, stdio: 'inherit' });
if (xtermBuild.status !== 0) {
	fail(`vsterm/xterm/build.mjs failed with exit code ${xtermBuild.status}`);
}
log('Building patched @xterm/addon-image...');
const imageAddonBuild = spawnSync(process.execPath, [path.join(repoRoot, 'vsterm', 'addon-image', 'build.mjs'), '--no-install'], { cwd: repoRoot, stdio: 'inherit' });
if (imageAddonBuild.status !== 0) {
	fail(`vsterm/addon-image/build.mjs failed with exit code ${imageAddonBuild.status}`);
}

// ---------------------------------------------------------------------------------------------
// 1. Clean output folder
// ---------------------------------------------------------------------------------------------
log(`Output folder: ${outDir}`);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------------------------------------
// 2. Electron runtime
// ---------------------------------------------------------------------------------------------
log('Copying Electron runtime...');
for (const entry of fs.readdirSync(electronDir, { withFileTypes: true })) {
	if (entry.name === 'Code - OSS.exe' || entry.name === 'debug.log' || entry.name === 'resources' || entry.name === 'version' || entry.name === 'LICENSE') {
		continue;
	}
	const src = path.join(electronDir, entry.name);
	const dest = path.join(outDir, entry.name);
	if (entry.isDirectory()) {
		copyDir(src, dest);
	} else {
		copyFile(src, dest);
	}
}

log('Branding Terminal.exe...');
const exePath = path.join(outDir, 'Terminal.exe');
copyFile(path.join(electronDir, 'Code - OSS.exe'), exePath);
const rcedit = path.join(repoRoot, 'node_modules', 'rcedit', 'bin', 'rcedit.exe');
const appVersion = '1.151.1';
const rceditArgs = [
	exePath,
	'--set-icon', path.join(repoRoot, 'resources', 'win32', 'code.ico'),
	'--set-file-version', appVersion,
	'--set-product-version', appVersion,
	'--set-version-string', 'ProductName', 'Terminal',
	'--set-version-string', 'FileDescription', 'Terminal',
	'--set-version-string', 'CompanyName', 'Terminal',
	'--set-version-string', 'LegalCopyright', 'Copyright (c) Terminal contributors',
	'--set-version-string', 'OriginalFilename', 'Terminal.exe',
	'--set-version-string', 'InternalName', 'Terminal',
];
const rceditResult = spawnSync(rcedit, rceditArgs, { stdio: 'inherit' });
if (rceditResult.status !== 0) {
	fail(`rcedit failed with exit code ${rceditResult.status}`);
}

// ---------------------------------------------------------------------------------------------
// 3. resources/app
// ---------------------------------------------------------------------------------------------
fs.mkdirSync(appDir, { recursive: true });

// 3a. out/ from the production bundle (without source maps)
log('Copying out/ (production workbench bundle)...');
const outSrc = bundleOut;
const outDest = path.join(appDir, 'out');
copyDir(outSrc, outDest, (src) => {
	const rel = path.relative(outSrc, src);
	if (rel === '') {
		return true;
	}
	// Source maps are only needed while debugging.
	if (rel.endsWith('.map')) {
		return false;
	}
	// The separate VS Code Sessions window (agents UI, chat backgrounds) is never opened by Terminal.
	const relPosix = rel.split(path.sep).join('/');
	if (relPosix === 'vs/sessions' || relPosix.startsWith('vs/sessions/')) {
		return false;
	}
	return true;
});

// 3b. product.json + package.json
log('Writing product.json and package.json...');
const buildDate = fs.readFileSync(path.join(outSrc, 'date'), 'utf8').trim();
const product = { ...repoProduct, commit: upstreamCommit, version: appVersion, date: buildDate };
writeJson(path.join(appDir, 'product.json'), product);
writeJson(path.join(appDir, 'package.json'), {
	name: 'terminal',
	version: appVersion,
	author: repoPkg.author,
	license: repoPkg.license,
	main: './out/main.js',
	type: 'module',
	private: true,
});
// Keep the lockfile-adjacent metadata out of the shipped app.

// 3c. Runtime node modules from the installed VS Code (same commit / Electron ABI).
log('Copying node_modules.asar and unpacked native modules...');
copyFile(path.join(installedApp, 'node_modules.asar'), path.join(appDir, 'node_modules.asar'));
const unpackedSrc = path.join(installedApp, 'node_modules.asar.unpacked');
const unpackedDest = path.join(appDir, 'node_modules.asar.unpacked');
const excludedUnpacked = ['@microsoft', '@devcontainers', '@vscode/ripgrep-universal', '@vscode/vsce-sign'];
copyDir(unpackedSrc, unpackedDest, (src) => {
	const rel = path.relative(unpackedSrc, src).split(path.sep).join('/');
	if (rel === '') {
		return true;
	}
	return !excludedUnpacked.some(ex => rel === ex || rel.startsWith(ex + '/'));
});
copyDir(path.join(installedApp, 'node_modules'), path.join(appDir, 'node_modules'));

// 3c-2. Fork-patched xterm.js (DOM renderer with cell-filling vector glyphs). terminalInstance.ts
// loads the terminal core from resources/app/node_modules instead of node_modules.asar.
const patchedXterm = path.join(repoRoot, 'vsterm', 'xterm', 'dist', 'xterm.js');
if (!fs.existsSync(patchedXterm)) {
	fail('vsterm/xterm/dist/xterm.js missing. Run "node vsterm/xterm/build.mjs" first.');
}
log('Copying patched @xterm/xterm...');
const xtermDest = path.join(appDir, 'node_modules', '@xterm', 'xterm');
copyFile(patchedXterm, path.join(xtermDest, 'lib', 'xterm.js'));
writeJson(path.join(xtermDest, 'package.json'), {
	name: '@xterm/xterm',
	version: '6.1.0-beta.337',
	main: 'lib/xterm.js',
	license: 'MIT'
});

// 3c-3. Fork-patched addon-image (Sixel + Kitty, no iTerm2 IIP). xtermAddonImporter.ts loads it
// from resources/app/node_modules instead of node_modules.asar.
const patchedImageAddon = path.join(repoRoot, 'vsterm', 'addon-image', 'dist', 'addon-image.js');
if (!fs.existsSync(patchedImageAddon)) {
	fail('vsterm/addon-image/dist/addon-image.js missing. Run "node vsterm/addon-image/build.mjs" first.');
}
log('Copying patched @xterm/addon-image...');
const imageAddonDest = path.join(appDir, 'node_modules', '@xterm', 'addon-image');
copyFile(patchedImageAddon, path.join(imageAddonDest, 'lib', 'addon-image.js'));
writeJson(path.join(imageAddonDest, 'package.json'), {
	name: '@xterm/addon-image',
	version: '0.10.0-beta.332',
	main: 'lib/addon-image.js',
	license: 'MIT'
});

// 3d. Built-in extensions needed by a terminal-only workbench
log('Copying built-in extensions...');
const extensionsSrc = path.join(repoRoot, 'extensions');
const extensionsDest = path.join(appDir, 'extensions');
const extensionCopies = {
	// Shell completions / suggestions in the terminal.
	'terminal-suggest': ['package.json', 'package.nls.json', 'out', 'media', 'README.md', 'ThirdPartyNotices.txt'],
	// Default color themes (Dark/Light 2026, ...).
	'theme-defaults': null,
	// Default file icon theme referenced by the 2026 themes.
	'theme-modern-icons': null,
	'theme-seti': null,
};
for (const [name, entries] of Object.entries(extensionCopies)) {
	const from = path.join(extensionsSrc, name);
	const to = path.join(extensionsDest, name);
	if (entries === null) {
		copyDir(from, to, (src) => {
			const rel = path.relative(from, src).split(path.sep);
			return rel[0] !== 'node_modules';
		});
	} else {
		for (const entry of entries) {
			const src = path.join(from, entry);
			if (!fs.existsSync(src)) {
				continue;
			}
			const dest = path.join(to, entry);
			if (fs.statSync(src).isDirectory()) {
				copyDir(src, dest, (s) => {
					const rel = path.relative(from, s).split(path.sep);
					return !rel.includes('test') && !rel.includes('tests') && rel[0] !== 'node_modules';
				});
			} else {
				copyFile(src, dest);
			}
		}
	}
}

// 3e. App icons (resources/app/resources/win32 is what the main process / workbench resolves)
log('Copying app icons...');
const iconsSrc = path.join(repoRoot, 'resources', 'win32');
const iconsDest = path.join(appDir, 'resources', 'win32');
fs.mkdirSync(iconsDest, { recursive: true });
for (const entry of fs.readdirSync(iconsSrc)) {
	if (/\.(ico|png)$/i.test(entry)) {
		copyFile(path.join(iconsSrc, entry), path.join(iconsDest, entry));
	}
}

// 3f. License files (MIT + third party notices)
for (const file of ['LICENSE.txt', 'ThirdPartyNotices.txt']) {
	const src = path.join(repoRoot, file);
	if (fs.existsSync(src)) {
		copyFile(src, path.join(appDir, file));
	}
}

// ---------------------------------------------------------------------------------------------
// 4. Summary
// ---------------------------------------------------------------------------------------------
function dirSize(dir) {
	let total = 0;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
	}
	return total;
}
const mb = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
log(`Done: ${outDir} (${mb(dirSize(outDir))})`);
log(`  Terminal.exe: ${mb(fs.statSync(exePath).size)}`);
log(`  resources/app/out: ${mb(dirSize(outDest))}`);
log(`  resources/app/extensions: ${mb(dirSize(extensionsDest))}`);
log(`  node_modules.asar: ${mb(fs.statSync(path.join(appDir, 'node_modules.asar')).size)}`);
log(`  node_modules.asar.unpacked: ${mb(dirSize(unpackedDest))}`);
log(`Start it with: "${exePath}"`);
