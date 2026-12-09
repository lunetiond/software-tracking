#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveProjectRoot } from './fetch-model.mjs';
import { REQUIRED_WASM_FILES, WASM_TARGET_DIR } from './setup-assets.mjs';

const root = resolveProjectRoot();
const failures = [];

function runStep(label, args) {
    console.log(`\n[build] ${label}`);
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', shell: false });
    if (result.error !== undefined) {
        failures.push(`${label} : ${result.error.message}`);
        return false;
    }
    if (result.status !== 0) {
        failures.push(`${label} : keluar dengan kode ${result.status === null ? 'null' : result.status}`);
        return false;
    }
    return true;
}

function fail(message) {
    console.error(`[build] ${message}`);
    process.exit(1);
}

const tscPath = resolve(root, 'node_modules/typescript/bin/tsc');
const vitePath = resolve(root, 'node_modules/vite/bin/vite.js');
if (!existsSync(tscPath) || !existsSync(vitePath)) {
    fail('dependensi belum terpasang. jalankan npm.cmd install terlebih dahulu');
}

const wasmDir = resolve(root, WASM_TARGET_DIR);
const missingWasm = REQUIRED_WASM_FILES.filter((name) => !existsSync(join(wasmDir, name)));
if (missingWasm.length > 0) {
    fail(`aset wasm belum lengkap : ${missingWasm.join(', ')}. jalankan npm.cmd run setup:assets`);
}
if (!existsSync(resolve(root, 'public/mediapipe/models/hand_landmarker.task'))) {
    fail('model hand_landmarker.task belum ada. jalankan npm.cmd run setup:assets');
}

if (!existsSync(resolve(root, 'electron/main.cts'))) {
    fail('electron/main.cts belum ada. bangun shell electron (agen core) sebelum build');
}
if (!existsSync(resolve(root, 'src/main.ts'))) {
    fail('src/main.ts belum ada. bangun composition root (tugas integrasi) sebelum build');
}

const electronOk = runStep('kompilasi electron ke dist-electron', [
    tscPath,
    '-p',
    'tsconfig.electron.json',
]);
const rendererOk = runStep('bundle renderer ke dist', [vitePath, 'build']);

if (!existsSync(resolve(root, 'dist-electron/main.cjs'))) {
    failures.push('dist-electron/main.cjs tidak dihasilkan (cek rootDir dan nama berkas .cts)');
}
if (!existsSync(resolve(root, 'dist/index.html'))) {
    failures.push('dist/index.html tidak dihasilkan oleh vite build');
}

if (failures.length > 0) {
    console.error('\n[build] gagal');
    for (const failure of failures) {
        console.error(`- ${failure}`);
    }
    process.exit(1);
}

console.log(`\n[build] selesai (${electronOk && rendererOk ? 'renderer + electron' : 'sebagian'})`);
