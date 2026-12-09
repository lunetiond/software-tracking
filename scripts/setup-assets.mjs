#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { fetchHandLandmarkerModel, resolveProjectRoot } from './fetch-model.mjs';

export const WASM_SOURCE_DIR = 'node_modules/@mediapipe/tasks-vision/wasm';
export const WASM_TARGET_DIR = 'public/mediapipe/wasm';

export const REQUIRED_WASM_FILES = [
    'vision_wasm_internal.js',
    'vision_wasm_internal.wasm',
    'vision_wasm_module_internal.js',
    'vision_wasm_module_internal.wasm',
];

async function hashFile(filePath) {
    const hash = createHash('sha256');
    let bytes = 0;
    await new Promise((resolvePromise, reject) => {
        const stream = createReadStream(filePath);
        stream.on('data', (chunk) => {
            bytes += chunk.length;
            hash.update(chunk);
        });
        stream.on('end', resolvePromise);
        stream.on('error', reject);
    });
    return { bytes, sha256: hash.digest('hex') };
}

async function readFileSize(filePath) {
    try {
        const info = await stat(filePath);
        return info.isFile() ? info.size : -1;
    } catch {
        return -1;
    }
}

export async function copyWasmAssets(options = {}) {
    const root = options.root === undefined ? resolveProjectRoot() : resolve(options.root);
    const sourceDir = resolve(root, WASM_SOURCE_DIR);
    const targetDir = resolve(root, WASM_TARGET_DIR);

    const sourceEntries = await readdir(sourceDir).catch(() => null);
    if (sourceEntries === null) {
        throw new Error(
            `sumber wasm tidak ditemukan : ${WASM_SOURCE_DIR}. jalankan npm.cmd install terlebih dahulu`,
        );
    }

    const missing = REQUIRED_WASM_FILES.filter((name) => !sourceEntries.includes(name));
    if (missing.length > 0) {
        throw new Error(`berkas wasm wajib tidak ada di paket : ${missing.join(', ')}`);
    }

    await mkdir(targetDir, { recursive: true });

    const copied = [];
    for (const name of REQUIRED_WASM_FILES) {
        const sourcePath = join(sourceDir, name);
        const targetPath = join(targetDir, name);
        const source = await hashFile(sourcePath);
        const existingSize = await readFileSize(targetPath);
        if (existingSize === source.bytes && (await hashFile(targetPath)).sha256 === source.sha256) {
            copied.push({ name, bytes: source.bytes, sha256: source.sha256, skipped: true });
            continue;
        }
        await copyFile(sourcePath, targetPath);
        const result = await hashFile(targetPath);
        if (result.sha256 !== source.sha256) {
            throw new Error(`salinan wasm tidak identik : ${name}`);
        }
        copied.push({ name, bytes: result.bytes, sha256: result.sha256, skipped: false });
    }

    const extras = sourceEntries.filter(
        (name) => /\.(js|wasm)$/.test(name) && !REQUIRED_WASM_FILES.includes(name),
    );

    return { sourceDir, targetDir, files: copied, extras };
}

export async function setupAssets(options = {}) {
    const root = options.root === undefined ? resolveProjectRoot() : resolve(options.root);
    const skipWasm = options.skipWasm === true;
    const skipModel = options.skipModel === true;
    const force = options.force === true;

    const wasm = skipWasm ? null : await copyWasmAssets({ root });
    const model = skipModel ? null : await fetchHandLandmarkerModel({ root, force });

    return { root, wasm, model };
}

const invokedDirectly =
    process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
    const options = {
        force: process.argv.includes('--force'),
        skipWasm: process.argv.includes('--skip-wasm'),
        skipModel: process.argv.includes('--skip-model'),
    };
    const root = resolveProjectRoot();
    try {
        const result = await setupAssets(options);
        if (result.wasm !== null) {
            for (const file of result.wasm.files) {
                const state = file.skipped ? 'sudah identik' : 'disalin';
                console.log(
                    `wasm : ${file.name} ${state} (${file.bytes} byte, sha256 ${file.sha256.slice(0, 12)}...)`,
                );
            }
            if (result.wasm.extras.length > 0) {
                console.log(`wasm : berkas tambahan diabaikan : ${result.wasm.extras.join(', ')}`);
            }
            console.log(`wasm : target ${relative(root, result.wasm.targetDir)}`);
        } else {
            console.log('wasm : dilewati (--skip-wasm)');
        }
        if (result.model !== null) {
            console.log(`model : ${result.model.skipped ? 'sudah ada, unduhan dilewati' : 'diunduh'}`);
            console.log(`model : bytes ${result.model.bytes}`);
            console.log(`model : sha256 ${result.model.sha256}`);
            console.log(`model : path ${relative(root, result.model.path)}`);
            console.log(`model : provenance ${relative(root, result.model.provenancePath)}`);
        } else {
            console.log('model : dilewati (--skip-model)');
        }
        console.log('aset : selesai');
    } catch (error) {
        console.error('aset : gagal');
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
