#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { resolveProjectRoot } from './fetch-model.mjs';
import { REQUIRED_WASM_FILES, WASM_TARGET_DIR } from './setup-assets.mjs';

const root = resolveProjectRoot();

function fail(label, detail) {
    console.error(`\n[verify] gagal pada tahap : ${label}`);
    console.error(`- ${detail}`);
    process.exit(1);
}

function runStep(label, command, args) {
    console.log(`\n[verify] ${label}`);
    const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: false });
    if (result.error !== undefined) {
        fail(label, result.error.message);
    }
    if (result.status !== 0) {
        fail(label, `keluar dengan kode ${result.status === null ? 'null' : result.status}`);
    }
}

async function findTestFiles(dir) {
    const collected = [];
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return collected;
    }
    for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            collected.push(...(await findTestFiles(fullPath)));
            continue;
        }
        if (entry.isFile() && entry.name.endsWith('.test.ts')) {
            collected.push(fullPath);
        }
    }
    return collected.sort();
}

function checkAssets() {
    const wasmDir = resolve(root, WASM_TARGET_DIR);
    const missing = REQUIRED_WASM_FILES.filter((name) => !existsSync(join(wasmDir, name)));
    const modelPath = resolve(root, 'public/mediapipe/models/hand_landmarker.task');
    if (missing.length > 0) {
        fail('aset lokal', `wasm belum lengkap : ${missing.join(', ')} (jalankan npm.cmd run setup:assets)`);
    }
    if (!existsSync(modelPath)) {
        fail('aset lokal', 'model hand_landmarker.task belum ada (jalankan npm.cmd run setup:assets)');
    }
    console.log('[verify] aset lokal lengkap');
}

const tscPath = resolve(root, 'node_modules/typescript/bin/tsc');
if (!existsSync(tscPath)) {
    console.error('[verify] typescript tidak terpasang. jalankan npm.cmd install terlebih dahulu');
    process.exit(1);
}

checkAssets();

runStep('typecheck renderer (tsconfig.json)', process.execPath, [tscPath, '-p', 'tsconfig.json']);

runStep('typecheck + emit electron (tsconfig.electron.json)', process.execPath, [
    tscPath,
    '-p',
    'tsconfig.electron.json',
]);

const securityHelperPath = resolve(root, 'dist-electron/security.cjs');
if (!existsSync(securityHelperPath)) {
    fail('emit electron', `${relative(root, securityHelperPath)} tidak dihasilkan`);
}

runStep('typecheck tests (tsconfig.tests.json)', process.execPath, [tscPath, '-p', 'tsconfig.tests.json']);

const testFiles = await findTestFiles(resolve(root, 'tests'));
if (testFiles.length === 0) {
    console.log('\n[verify] tidak ada berkas *.test.ts, tahap fixture dilewati');
} else {
    const labels = testFiles.map((file) => relative(root, file));
    console.log(`\n[verify] fixture node test : ${labels.join(', ')}`);
    runStep('fixture node test', process.execPath, ['--test', ...testFiles]);
}

console.log('\n[verify] lulus');
