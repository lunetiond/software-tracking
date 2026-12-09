
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const securityUrl = new URL('../../electron/security.cts', import.meta.url);
const mainUrl = new URL('../../electron/main.cts', import.meta.url);
const preloadUrl = new URL('../../electron/preload.cts', import.meta.url);
const securityCjsPath = fileURLToPath(new URL('../../dist-electron/security.cjs', import.meta.url));

const securitySource = readFileSync(securityUrl, 'utf8');
const mainSource = readFileSync(mainUrl, 'utf8');
const preloadSource = readFileSync(preloadUrl, 'utf8');

interface SecurityModule {
    readonly APP_SCHEME: string;
    readonly APP_HOST: string;
    readonly APP_ORIGIN: string;
    readonly APP_INDEX: string;
    readonly APP_ENTRY_URL: string;
    readonly VISIBILITY_CHANNEL: string;
    readonly CONTENT_SECURITY_POLICY: string;
    isAppUrl(value: string | null | undefined): boolean;
    appPathFromUrl(rawUrl: string): string | null;
    contentTypeFor(filePath: string): string;
    resolveSafeFile(distDir: string, relativePath: string): Promise<string | null>;
}

function loadSecurity(): SecurityModule {
    assert.ok(
        existsSync(securityCjsPath),
        `helper hasil kompilasi tidak ada di ${securityCjsPath} ; tahap emit electron pada scripts/verify.mjs harus berjalan lebih dulu`,
    );
    const requireCjs = createRequire(import.meta.url);
    const loaded = requireCjs(securityCjsPath) as Partial<SecurityModule>;
    for (const helper of ['isAppUrl', 'appPathFromUrl', 'contentTypeFor', 'resolveSafeFile'] as const) {
        assert.equal(typeof loaded[helper], 'function', `security.cjs harus mengekspor ${helper}`);
    }
    return loaded as SecurityModule;
}

const security = loadSecurity();

test('security.cts memuat csp ketat tanpa unsafe-eval', () => {
    assert.ok(securitySource.includes("default-src 'self'"));
    assert.ok(securitySource.includes("'wasm-unsafe-eval'"));
    assert.ok(!securitySource.includes("'unsafe-eval'"));
    assert.ok(securitySource.includes("connect-src 'self'"));
    assert.ok(securitySource.includes("worker-src 'none'"));
    assert.ok(securitySource.includes("frame-ancestors 'none'"));
    assert.ok(!securitySource.includes('http://'));
    assert.ok(!securitySource.includes('https://'));
});

test('security.cts membatasi protokol, izin, dan jaringan', () => {
    assert.ok(securitySource.includes("APP_SCHEME = 'app'"));
    assert.ok(securitySource.includes("APP_HOST = 'software-tracker'"));
    assert.ok(securitySource.includes("'.wasm': 'application/wasm'"));
    assert.ok(securitySource.includes('standard: true'));
    assert.ok(securitySource.includes('secure: true'));
    assert.ok(securitySource.includes('supportFetchAPI: true'));
    assert.ok(securitySource.includes('bypassCSP: false'));
    assert.ok(securitySource.includes('setPermissionCheckHandler'));
    assert.ok(securitySource.includes('setPermissionRequestHandler'));
    assert.ok(securitySource.includes('setDevicePermissionHandler'));
    assert.ok(securitySource.includes('onBeforeRequest'));
    assert.ok(securitySource.includes('setWindowOpenHandler'));
    assert.ok(securitySource.includes('will-navigate'));
    assert.ok(securitySource.includes('will-redirect'));
    assert.ok(securitySource.includes('will-attach-webview'));
    assert.ok(securitySource.includes('lstat'));
    assert.ok(securitySource.includes('realpath'));
});

test('security.cts memakai kanal visibilitas yang sama dengan preload', () => {
    assert.ok(securitySource.includes("VISIBILITY_CHANNEL = 'software-tracker:visibility'"));
    assert.ok(preloadSource.includes("'software-tracker:visibility'"));
});

test('main.cts memakai jendela dan webpreferences yang disepakati', () => {
    assert.ok(mainSource.includes('1280'));
    assert.ok(mainSource.includes('720'));
    assert.ok(mainSource.includes('800'));
    assert.ok(mainSource.includes('600'));
    assert.ok(mainSource.includes('autoHideMenuBar: true'));
    assert.ok(mainSource.includes('sandbox: true'));
    assert.ok(mainSource.includes('contextIsolation: true'));
    assert.ok(mainSource.includes('nodeIntegration: false'));
    assert.ok(mainSource.includes('nodeIntegrationInSubFrames: false'));
    assert.ok(mainSource.includes('webviewTag: false'));
    assert.ok(mainSource.includes('webSecurity: true'));
    assert.ok(mainSource.includes("join(__dirname, 'preload.cjs')"));
    assert.ok(mainSource.includes('loadURL(APP_ENTRY_URL)'));
    assert.ok(mainSource.includes("web-contents-created"));
    assert.ok(mainSource.includes('hardenSession(session.defaultSession)'));
    assert.ok(mainSource.includes("process.platform !== 'darwin'"));
});

test('preload.cts hanya mengekspos subscription visibilitas', () => {
    assert.ok(preloadSource.includes('exposeInMainWorld'));
    assert.ok(preloadSource.includes("'softwareTracker'"));
    assert.ok(preloadSource.includes('onVisibilityChange'));
    assert.ok(!preloadSource.includes('ipcRenderer.invoke'));
    assert.ok(!preloadSource.includes('ipcRenderer.send'));
    assert.ok(!preloadSource.includes("require('fs')"));
    assert.ok(!preloadSource.includes("require('node:"));
    assert.ok(!preloadSource.includes('webFrame'));
});

test('helper nyata menegakkan skema dan host aplikasi', () => {
    assert.equal(security.APP_SCHEME, 'app');
    assert.equal(security.APP_HOST, 'software-tracker');
    assert.equal(security.APP_ORIGIN, 'app://software-tracker');
    assert.equal(security.APP_INDEX, 'index.html');
    assert.equal(security.APP_ENTRY_URL, 'app://software-tracker/index.html');
    assert.equal(security.VISIBILITY_CHANNEL, 'software-tracker:visibility');

    assert.equal(security.isAppUrl(security.APP_ENTRY_URL), true);
    assert.equal(security.isAppUrl('app://software-tracker/'), true);
    assert.equal(security.isAppUrl('https://example.com/index.html'), false);
    assert.equal(security.isAppUrl('file:///index.html'), false);
    assert.equal(security.isAppUrl('app://evil/index.html'), false);
    assert.equal(security.isAppUrl('app://software-tracker.evil/index.html'), false);
    assert.equal(security.isAppUrl('app://software-tracker./index.html'), false);
    assert.equal(security.isAppUrl(''), false);
    assert.equal(security.isAppUrl(null), false);
    assert.equal(security.isAppUrl(undefined), false);
});

test('helper nyata menolak traversal setelah decode url', () => {
    assert.equal(security.appPathFromUrl(security.APP_ENTRY_URL), 'index.html');
    assert.equal(security.appPathFromUrl('app://software-tracker/'), 'index.html');
    assert.equal(security.appPathFromUrl('app://software-tracker/assets/app.js'), 'assets/app.js');
    assert.equal(security.appPathFromUrl('app://software-tracker/assets/'), 'assets/index.html');

    const rejected = [
        'app://software-tracker/a%5Cb.txt',
        'app://software-tracker/a%2F..%2Fb.txt',
        'app://software-tracker/%2e%2e/secret.txt',
        'app://software-tracker/a//b.txt',
        'app://software-tracker/a%00b.txt',
        'app://software-tracker./index.html',
        'https://example.com/index.html',
    ];
    for (const url of rejected) {
        assert.equal(security.appPathFromUrl(url), null, `harus ditolak : ${url}`);
    }
});

test('helper nyata menetapkan mime eksplisit dan csp ketat', () => {
    assert.equal(security.contentTypeFor('hand_landmarker.task'), 'application/octet-stream');
    assert.equal(security.contentTypeFor('vision.wasm'), 'application/wasm');
    assert.equal(security.contentTypeFor('index.html'), 'text/html; charset=utf-8');
    assert.equal(security.contentTypeFor('bundle.js'), 'text/javascript; charset=utf-8');
    assert.equal(security.contentTypeFor('tanpa-ekstensi'), 'application/octet-stream');

    assert.ok(security.CONTENT_SECURITY_POLICY.includes("'wasm-unsafe-eval'"));
    assert.ok(!security.CONTENT_SECURITY_POLICY.includes("'unsafe-eval'"));
    assert.ok(security.CONTENT_SECURITY_POLICY.includes("default-src 'self'"));
    assert.ok(security.CONTENT_SECURITY_POLICY.includes("connect-src 'self'"));
    assert.ok(security.CONTENT_SECURITY_POLICY.includes("frame-ancestors 'none'"));
});

interface DistFixture {
    readonly root: string;
    readonly dist: string;
    readonly outside: string;
}

function createDistFixture(): DistFixture {
    const root = mkdtempSync(join(tmpdir(), 'software-tracker-security-'));
    const dist = join(root, 'dist');
    const outside = join(root, 'outside');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    mkdirSync(join(dist, 'sub'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html>');
    writeFileSync(join(dist, 'assets', 'app.js'), 'export {};');
    writeFileSync(join(dist, 'sub', 'index.html'), '<!doctype html>');
    writeFileSync(join(outside, 'secret.txt'), 'jangan dibaca');
    return { root, dist, outside };
}

function createDirectoryLink(target: string, linkPath: string): void {
    symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

test('helper nyata menjaga berkas tetap di dalam dist termasuk symlink', async (t) => {
    const fixture = createDistFixture();
    t.after(() => {
        rmSync(fixture.root, { recursive: true, force: true });
    });

    assert.equal(
        await security.resolveSafeFile(fixture.dist, 'index.html'),
        join(fixture.dist, 'index.html'),
    );
    assert.equal(
        await security.resolveSafeFile(fixture.dist, 'assets/app.js'),
        join(fixture.dist, 'assets', 'app.js'),
    );
    assert.equal(
        await security.resolveSafeFile(fixture.dist, 'sub'),
        join(fixture.dist, 'sub', 'index.html'),
    );

    assert.equal(await security.resolveSafeFile(fixture.dist, '../outside/secret.txt'), null);
    assert.equal(await security.resolveSafeFile(fixture.dist, 'assets/../../outside/secret.txt'), null);
    assert.equal(await security.resolveSafeFile(fixture.dist, '..'), null);
    assert.equal(await security.resolveSafeFile(fixture.dist, 'missing.txt'), null);

    createDirectoryLink(fixture.outside, join(fixture.dist, 'link'));
    assert.equal(await security.resolveSafeFile(fixture.dist, 'link'), null);
    assert.equal(await security.resolveSafeFile(fixture.dist, 'link/secret.txt'), null);
});
