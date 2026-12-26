/**
 * Copies the prebuilt native Electron addons (node-pty, spdlog, native-keymap, ...) from a local
 * VS Code installation into this source tree's node_modules.
 *
 * Why: building native modules from source needs a C++ toolchain (Visual Studio Build Tools).
 * If none is installed, `pnpm install` cannot compile them. The installed VS Code on this machine
 * was built from the exact same source commit and Electron version, so its native binaries are
 * ABI-identical and can be reused. This is only needed for local development runs, not for the
 * fork's own logic.
 *
 * Usage: node vsterm/sync-native.mjs [--unpacked <path to node_modules.asar.unpacked>]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..');

function findUnpacked() {
	const argIndex = process.argv.indexOf('--unpacked');
	if (argIndex !== -1 && process.argv[argIndex + 1]) {
		return path.resolve(process.argv[argIndex + 1]);
	}
	if (process.env.TERMINAL_PREBUILT_UNPACKED) {
		return path.resolve(process.env.TERMINAL_PREBUILT_UNPACKED);
	}
	const candidates = [];
	const localAppData = process.env.LOCALAPPDATA;
	if (localAppData) {
		const base = path.join(localAppData, 'Programs', 'Microsoft VS Code');
		// Newer installs: <base>/<commit[-hash]>/resources/app/node_modules.asar.unpacked
		if (fs.existsSync(base)) {
			for (const entry of fs.readdirSync(base)) {
				const versioned = path.join(base, entry, 'resources', 'app', 'node_modules.asar.unpacked');
				if (fs.existsSync(versioned)) {
					candidates.push(versioned);
				}
			}
			// Classic layout: <base>/resources/app/node_modules.asar.unpacked
			const classic = path.join(base, 'resources', 'app', 'node_modules.asar.unpacked');
			if (fs.existsSync(classic)) {
				candidates.push(classic);
			}
		}
		for (const exe of ['Code.exe', 'Code - Insiders.exe']) {
			const programFiles = process.env.ProgramFiles;
			if (programFiles) {
				const standard = path.join(programFiles, 'Microsoft VS Code', 'resources', 'app', 'node_modules.asar.unpacked');
				if (fs.existsSync(standard)) {
					candidates.push(standard);
				}
			}
		}
	}
	if (candidates.length === 0) {
		throw new Error('Could not find a local VS Code installation. Pass --unpacked <path> or set TERMINAL_PREBUILT_UNPACKED.');
	}
	return candidates[0];
}

/** Lists package directories (e.g. "node-pty", "@vscode/spdlog") inside an unpacked node_modules dir. */
function listPackages(dir) {
	const result = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (!entry.isDirectory()) {
			continue;
		}
		if (entry.name.startsWith('@')) {
			for (const scoped of fs.readdirSync(path.join(dir, entry.name), { withFileTypes: true })) {
				if (scoped.isDirectory()) {
					result.push(`${entry.name}/${scoped.name}`);
				}
			}
		} else {
			result.push(entry.name);
		}
	}
	return result;
}

/** Finds all installed copies of a package in this repo's pnpm node_modules. */
function findPackageDirs(pkgName) {
	const dirs = new Set();
	const direct = path.join(root, 'node_modules', pkgName);
	if (fs.existsSync(direct)) {
		dirs.add(fs.realpathSync(direct));
	}
	const pnpmDir = path.join(root, 'node_modules', '.pnpm');
	if (fs.existsSync(pnpmDir)) {
		const mangled = pkgName.replace('/', '+');
		for (const entry of fs.readdirSync(pnpmDir)) {
			if (entry === mangled || entry.startsWith(`${mangled}@`)) {
				const candidate = path.join(pnpmDir, entry, 'node_modules', pkgName);
				if (fs.existsSync(candidate)) {
					dirs.add(fs.realpathSync(candidate));
				}
			}
		}
	}
	return [...dirs];
}

function copyFile(src, dest) {
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(src, dest);
}

const unpacked = findUnpacked();
console.log(`Using prebuilt native modules from: ${unpacked}`);

// Only these packages need a native build that we cannot run without a C++ toolchain. Everything
// else (including node-pty prebuilds) is installed by pnpm itself.
const binaryExt = /\.(node|dll|exe)$/i;
let copied = 0;
let missing = 0;

for (const pkgName of listPackages(unpacked)) {
	// Skip huge non-essential bundles that are not needed for the terminal core.
	if (pkgName.startsWith('@microsoft/copilot-sdk') || pkgName === '@devcontainers/cli' || pkgName === '@vscode/ripgrep-universal' || pkgName === '@vscode/vsce-sign') {
		continue;
	}
	const srcPkgDir = path.join(unpacked, pkgName);
	const files = [];
	const walk = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (binaryExt.test(entry.name)) {
				files.push(path.relative(srcPkgDir, full));
			}
		}
	};
	walk(srcPkgDir);
	if (files.length === 0) {
		continue;
	}
	const destDirs = findPackageDirs(pkgName);
	if (destDirs.length === 0) {
		console.warn(`  [skip] ${pkgName}: not installed in node_modules`);
		continue;
	}
	for (const destDir of destDirs) {
		for (const rel of files) {
			const src = path.join(srcPkgDir, rel);
			const dest = path.join(destDir, rel);
			copyFile(src, dest);
			copied++;
		}
		console.log(`  ${pkgName}: ${files.length} file(s) -> ${path.relative(root, destDir)}`);
	}
}

if (copied === 0) {
	missing++;
	console.error('No native binaries were copied. Check that pnpm install has run.');
	process.exit(1);
}
console.log(`Copied ${copied} native binaries (missing=${missing}).`);
