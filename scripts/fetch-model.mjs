#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MODEL_URL =
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export const MODEL_TIMEOUT_MS = 60_000;
export const MODEL_MAX_BYTES = 64 * 1024 * 1024;
export const MODEL_MIN_BYTES = 1 * 1024 * 1024;
export const DEFAULT_MODEL_PATH = 'public/mediapipe/models/hand_landmarker.task';

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_SIGNATURE_SCAN_BYTES = 1024;

export function resolveProjectRoot() {
    return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

function describeError(error) {
    if (error instanceof Error) {
        if (error.name === 'TimeoutError') {
            return `timeout ${MODEL_TIMEOUT_MS} ms`;
        }
        return error.message;
    }
    return String(error);
}

function isReplaceError(error) {
    const code = error && typeof error === 'object' ? error.code : undefined;
    return code === 'EEXIST' || code === 'EPERM' || code === 'EACCES' || code === 'ENOTEMPTY';
}

async function replaceFile(from, to) {
    try {
        await rename(from, to);
        return;
    } catch (error) {
        if (!isReplaceError(error)) {
            throw error;
        }
    }
    await rm(to, { force: true });
    await rename(from, to);
}

async function fileSize(filePath) {
    try {
        const info = await stat(filePath);
        return info.isFile() ? info.size : 0;
    } catch {
        return 0;
    }
}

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

async function hasModelSignature(filePath) {
    let handle;
    try {
        handle = await open(filePath, 'r');
        const head = Buffer.alloc(ZIP_SIGNATURE_SCAN_BYTES);
        const { bytesRead } = await handle.read(head, 0, ZIP_SIGNATURE_SCAN_BYTES, 0);
        if (bytesRead < ZIP_MAGIC.length) {
            return false;
        }
        return head.subarray(0, bytesRead).indexOf(ZIP_MAGIC) >= 0;
    } catch {
        return false;
    } finally {
        if (handle !== undefined) {
            await handle.close();
        }
    }
}

async function readProvenance(provenancePath) {
    try {
        const raw = await readFile(provenancePath, 'utf8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

async function writeJsonAtomic(filePath, data) {
    const tempPath = `${filePath}.${process.pid}.tmp`;
    await mkdir(dirname(filePath), { recursive: true });
    await new Promise((resolvePromise, reject) => {
        const stream = createWriteStream(tempPath, { flags: 'w' });
        stream.on('error', reject);
        stream.end(`${JSON.stringify(data, null, 2)}\n`, () => resolvePromise(undefined));
    });
    await replaceFile(tempPath, filePath);
}

async function streamResponseToFile(body, filePath, limitBytes) {
    const hash = createHash('sha256');
    let bytes = 0;
    const meter = new Transform({
        transform(chunk, _encoding, callback) {
            bytes += chunk.length;
            if (bytes > limitBytes) {
                callback(new Error(`unduhan melebihi batas ${limitBytes} byte`));
                return;
            }
            hash.update(chunk);
            callback(null, chunk);
        },
    });
    await pipeline(Readable.fromWeb(body), meter, createWriteStream(filePath, { flags: 'wx' }));
    return { bytes, sha256: hash.digest('hex') };
}

export async function fetchHandLandmarkerModel(options = {}) {
    const root = options.root === undefined ? resolveProjectRoot() : resolve(options.root);
    const modelPath = resolve(root, options.targetPath ?? DEFAULT_MODEL_PATH);
    const provenancePath = `${modelPath}.provenance.json`;
    const url = options.url ?? MODEL_URL;
    const force = options.force === true;

    await mkdir(dirname(modelPath), { recursive: true });

    if (!force) {
        const existingBytes = await fileSize(modelPath);
        if (existingBytes >= MODEL_MIN_BYTES && (await hasModelSignature(modelPath))) {
            const existing = await hashFile(modelPath);
            const previous = await readProvenance(provenancePath);
            if (previous === null || previous.sha256 !== existing.sha256) {
                await writeJsonAtomic(provenancePath, {
                    schema: 1,
                    name: 'hand_landmarker.task',
                    url,
                    downloadedAt: new Date().toISOString(),
                    bytes: existing.bytes,
                    sha256: existing.sha256,
                    timeoutMs: MODEL_TIMEOUT_MS,
                    maxBytes: MODEL_MAX_BYTES,
                    note: 'hash berkas lokal yang sudah ada, bukan checksum upstream terverifikasi',
                });
            }
            return {
                skipped: true,
                bytes: existing.bytes,
                sha256: existing.sha256,
                path: modelPath,
                provenancePath,
                url,
            };
        }
    }

    let response;
    try {
        response = await fetch(url, {
            signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
            redirect: 'follow',
            headers: { accept: 'application/octet-stream' },
        });
    } catch (error) {
        throw new Error(`unduhan model gagal : ${describeError(error)}`);
    }

    if (!response.ok) {
        throw new Error(`unduhan model gagal : http ${response.status} ${response.statusText}`);
    }
    const contentType = response.headers.get('content-type');
    if (contentType !== null && /text\/html/i.test(contentType)) {
        throw new Error('unduhan model gagal : respons html, bukan berkas model');
    }
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MODEL_MAX_BYTES) {
        throw new Error(`unduhan model gagal : content-length ${declaredLength} melebihi batas`);
    }
    if (response.body === null) {
        throw new Error('unduhan model gagal : body kosong');
    }

    const tempPath = `${modelPath}.${process.pid}.${Date.now()}.download`;
    let written;
    try {
        written = await streamResponseToFile(response.body, tempPath, MODEL_MAX_BYTES);
        if (written.bytes < MODEL_MIN_BYTES) {
            throw new Error(`unduhan model gagal : berkas terlalu kecil (${written.bytes} byte)`);
        }
        if (!(await hasModelSignature(tempPath))) {
            throw new Error('unduhan model gagal : berkas bukan bundel .task yang sah');
        }
        await replaceFile(tempPath, modelPath);
    } catch (error) {
        await rm(tempPath, { force: true });
        throw error instanceof Error ? error : new Error(String(error));
    }

    await writeJsonAtomic(provenancePath, {
        schema: 1,
        name: 'hand_landmarker.task',
        url,
        downloadedAt: new Date().toISOString(),
        bytes: written.bytes,
        sha256: written.sha256,
        contentType: contentType ?? null,
        timeoutMs: MODEL_TIMEOUT_MS,
        maxBytes: MODEL_MAX_BYTES,
        note: 'hash unduhan lokal, bukan checksum upstream terverifikasi',
    });

    return {
        skipped: false,
        bytes: written.bytes,
        sha256: written.sha256,
        path: modelPath,
        provenancePath,
        url,
    };
}

const invokedDirectly =
    process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
    const force = process.argv.includes('--force');
    const root = resolveProjectRoot();
    try {
        const result = await fetchHandLandmarkerModel({ force, root });
        console.log(`model : ${result.skipped ? 'sudah ada, unduhan dilewati' : 'diunduh'}`);
        console.log(`bytes : ${result.bytes}`);
        console.log(`sha256 : ${result.sha256}`);
        console.log(`path : ${relative(root, result.path)}`);
        console.log(`provenance : ${relative(root, result.provenancePath)}`);
    } catch (error) {
        console.error('model : gagal');
        console.error(describeError(error));
        process.exitCode = 1;
    }
}
