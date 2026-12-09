#!/usr/bin/env node

import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { resolveProjectRoot } from './fetch-model.mjs';

const DEFAULT_PORT = 4173;
const HOST = '127.0.0.1';

const CSP = [
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self' blob: data:",
].join('; ');

const MIME_TYPES = new Map([
    ['.html', 'text/html; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.mjs', 'text/javascript; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.wasm', 'application/wasm'],
    ['.task', 'application/octet-stream'],
    ['.bin', 'application/octet-stream'],
    ['.data', 'application/octet-stream'],
    ['.map', 'application/json; charset=utf-8'],
    ['.svg', 'image/svg+xml'],
    ['.png', 'image/png'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.webp', 'image/webp'],
    ['.ico', 'image/x-icon'],
    ['.woff', 'font/woff'],
    ['.woff2', 'font/woff2'],
    ['.ttf', 'font/ttf'],
    ['.txt', 'text/plain; charset=utf-8'],
]);

const root = resolveProjectRoot();
const distRoot = resolve(root, 'dist');
let distRootReal = distRoot;

function isInsideDist(target) {
    const relativePath = relative(distRootReal, target);
    return relativePath !== '' && !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

function readPort(argv) {
    const index = argv.indexOf('--port');
    if (index === -1) {
        return DEFAULT_PORT;
    }
    const value = Number(argv[index + 1]);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) {
        throw new Error('argumen --port harus bilangan bulat 1024..65535');
    }
    return value;
}

function sendText(response, status, body, extraHeaders = {}) {
    response.writeHead(status, {
        'content-type': 'text/plain; charset=utf-8',
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
        ...extraHeaders,
    });
    response.end(body);
}

function resolveAssetPath(urlPath) {
    let decoded;
    try {
        decoded = decodeURIComponent(urlPath);
    } catch {
        return null;
    }
    if (decoded.includes('\0')) {
        return null;
    }
    const normalized = normalize(decoded).replace(/^([/\\])+/, '');
    const candidate = resolve(join(distRoot, normalized === '' ? 'index.html' : normalized));
    const relativePath = relative(distRoot, candidate);
    if (relativePath.startsWith('..') || isAbsolute(relativePath) || relativePath.split(/[\\/]/).includes('..')) {
        return null;
    }
    return candidate;
}

async function handleRequest(request, response) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendText(response, 405, 'metode tidak diizinkan', { allow: 'GET, HEAD' });
        return;
    }

    const requestUrl = new URL(request.url ?? '/', `http://${HOST}`);
    let assetPath = resolveAssetPath(requestUrl.pathname);
    if (assetPath === null) {
        sendText(response, 400, 'path tidak valid');
        return;
    }

    let info = null;
    try {
        info = await stat(assetPath);
        if (info.isDirectory()) {
            assetPath = join(assetPath, 'index.html');
            info = await stat(assetPath);
        }
    } catch {
        info = null;
    }

    if (info === null || !info.isFile()) {
        sendText(response, 404, 'berkas tidak ditemukan');
        return;
    }

    let realAssetPath;
    try {
        realAssetPath = await realpath(assetPath);
    } catch {
        sendText(response, 404, 'berkas tidak ditemukan');
        return;
    }
    if (!isInsideDist(realAssetPath)) {
        sendText(response, 404, 'berkas tidak ditemukan');
        return;
    }

    const headers = {
        'content-type': MIME_TYPES.get(extname(realAssetPath).toLowerCase()) ?? 'application/octet-stream',
        'content-length': String(info.size),
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
    };

    if (request.method === 'HEAD') {
        response.writeHead(200, headers);
        response.end();
        return;
    }

    response.writeHead(200, headers);
    const stream = createReadStream(realAssetPath);
    stream.on('error', () => {
        response.destroy();
    });
    stream.pipe(response);
}

let port;
try {
    port = readPort(process.argv.slice(2));
} catch (error) {
    console.error(`[serve-verify] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}

const distExists = await stat(distRoot).then(
    (info) => info.isDirectory(),
    () => false,
);

if (!distExists) {
    console.error(`[serve-verify] ${distRoot} belum ada. jalankan npm.cmd run build setelah izin verifikasi.`);
    process.exit(1);
}

try {
    distRootReal = await realpath(distRoot);
} catch {
    distRootReal = distRoot;
}

const server = createServer((request, response) => {
    handleRequest(request, response).catch(() => {
        if (response.headersSent || response.writableEnded || response.destroyed) {
            response.destroy();
            return;
        }
        sendText(response, 500, 'kesalahan server');
    });
});

server.listen(port, HOST, () => {
    console.log(`[serve-verify] dist dilayani di http://${HOST}:${port}/ (loopback, tanpa vite, tanpa env)`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        server.close(() => {
            process.exit(0);
        });
    });
}
