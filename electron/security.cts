
import { promises as fs } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { MediaAccessPermissionRequest, Session, WebContents } from 'electron';

export const APP_SCHEME = 'app';
export const APP_HOST = 'software-tracker';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_INDEX = 'index.html';
export const APP_ENTRY_URL = `${APP_ORIGIN}/${APP_INDEX}`;

export const VISIBILITY_CHANNEL = 'software-tracker:visibility';

export interface VisibilityMessage {
    readonly visible: boolean;
}

export const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "worker-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
].join('; ');

const CONTENT_TYPES: Readonly<Record<string, string>> = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.cjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.task': 'application/octet-stream',
    '.tflite': 'application/octet-stream',
    '.bin': 'application/octet-stream',
    '.data': 'application/octet-stream',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
};

export function contentTypeFor(filePath: string): string {
    return CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

export function isAppUrl(value: string | null | undefined): boolean {
    if (typeof value !== 'string' || value.length === 0) {
        return false;
    }
    try {
        const parsed = new URL(value);
        return parsed.protocol === `${APP_SCHEME}:` && parsed.hostname === APP_HOST;
    } catch {
        return false;
    }
}

export function appPathFromUrl(rawUrl: string): string | null {
    if (!isAppUrl(rawUrl)) {
        return null;
    }
    const schemeIndex = rawUrl.indexOf('://');
    const firstSlash = rawUrl.indexOf('/', schemeIndex + 3);
    const rawPath = firstSlash < 0 ? '/' : rawUrl.slice(firstSlash).split(/[?#]/, 1)[0] ?? '/';
    for (const segment of rawPath.split('/')) {
        if (segment.length === 0) {
            continue;
        }
        let decoded: string;
        try {
            decoded = decodeURIComponent(segment);
        } catch {
            return null;
        }
        if (
            decoded === '.' ||
            decoded === '..' ||
            decoded.includes('\\') ||
            decoded.includes('\0')
        ) {
            return null;
        }
    }
    const parsed = new URL(rawUrl);
    let pathname = parsed.pathname;
    if (pathname === '' || pathname === '/') {
        return APP_INDEX;
    }
    try {
        pathname = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    if (pathname.includes('\0') || pathname.includes('\\')) {
        return null;
    }

    const trailingSlash = pathname.endsWith('/');
    const trimmed = pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    if (trimmed.length === 0) {
        return APP_INDEX;
    }

    const segments = trimmed.split('/');
    for (const segment of segments) {
        if (segment.length === 0 || segment === '.' || segment === '..') {
            return null;
        }
        if (segment.includes(':')) {
            return null;
        }
    }

    return trailingSlash ? `${trimmed}/${APP_INDEX}` : trimmed;
}

export async function resolveSafeFile(
    distDir: string,
    relativePath: string,
): Promise<string | null> {
    const base = resolve(distDir);
    const candidate = resolve(base, relativePath);
    if (candidate !== base && !candidate.startsWith(base + sep)) {
        return null;
    }
    try {
        const info = await fs.lstat(candidate);
        if (info.isSymbolicLink()) {
            return null;
        }
        let target = candidate;
        if (info.isDirectory()) {
            target = join(candidate, APP_INDEX);
            const childInfo = await fs.lstat(target);
            if (childInfo.isSymbolicLink() || !childInfo.isFile()) {
                return null;
            }
        } else if (!info.isFile()) {
            return null;
        }

        const realBase = await fs.realpath(base);
        const realTarget = await fs.realpath(target);
        const prefix = realBase.endsWith(sep) ? realBase : realBase + sep;
        if (realTarget !== realBase && !realTarget.startsWith(prefix)) {
            return null;
        }
        return target;
    } catch {
        return null;
    }
}

export function registerSchemePrivileges(): void {
    const { protocol } = require('electron') as typeof import('electron');
    protocol.registerSchemesAsPrivileged([
        {
            scheme: APP_SCHEME,
            privileges: {
                standard: true,
                secure: true,
                supportFetchAPI: true,
                corsEnabled: true,
                stream: true,
                codeCache: true,
                bypassCSP: false,
            },
        },
    ]);
}

function notFoundResponse(): Response {
    return new Response('not found', {
        status: 404,
        headers: {
            'content-type': 'text/plain; charset=utf-8',
            'x-content-type-options': 'nosniff',
        },
    });
}

export function registerAppProtocol(distDir: string): void {
    const { protocol } = require('electron') as typeof import('electron');
    protocol.handle(APP_SCHEME, async (request: Request): Promise<Response> => {
        const method = request.method.toUpperCase();
        if (method !== 'GET' && method !== 'HEAD') {
            return new Response('method not allowed', {
                status: 405,
                headers: {
                    'content-type': 'text/plain; charset=utf-8',
                    'x-content-type-options': 'nosniff',
                },
            });
        }

        const relativePath = appPathFromUrl(request.url);
        if (relativePath === null) {
            return notFoundResponse();
        }
        const filePath = await resolveSafeFile(distDir, relativePath);
        if (filePath === null) {
            return notFoundResponse();
        }

        try {
            const data = await fs.readFile(filePath);
            const headers: Record<string, string> = {
                'content-type': contentTypeFor(filePath),
                'x-content-type-options': 'nosniff',
                'cache-control': 'no-store',
            };
            if (relativePath.endsWith('.html') || relativePath.endsWith('.htm')) {
                headers['content-security-policy'] = CONTENT_SECURITY_POLICY;
            }
            const body = method === 'HEAD' ? null : new Uint8Array(data);
            return new Response(body, { status: 200, headers });
        } catch {
            return notFoundResponse();
        }
    });
}

export function isAllowedMediaCheck(
    permission: string,
    requestingOrigin: string,
    details: { readonly isMainFrame: boolean; readonly mediaType?: string; readonly securityOrigin?: string },
): boolean {
    if (permission !== 'media') {
        return false;
    }
    if (!details.isMainFrame) {
        return false;
    }
    if (details.mediaType !== 'video') {
        return false;
    }
    return isAppUrl(requestingOrigin) || isAppUrl(details.securityOrigin);
}

export function isAllowedMediaRequest(details: MediaAccessPermissionRequest): boolean {
    if (!details.isMainFrame) {
        return false;
    }
    const mediaTypes = details.mediaTypes ?? [];
    if (!mediaTypes.includes('video') || mediaTypes.includes('audio')) {
        return false;
    }
    return isAppUrl(details.securityOrigin) || isAppUrl(details.requestingUrl);
}

export function hardenSession(session: Session): void {
    session.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) =>
        isAllowedMediaCheck(permission, requestingOrigin, details),
    );

    session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
        if (permission !== 'media') {
            callback(false);
            return;
        }
        callback(isAllowedMediaRequest(details as MediaAccessPermissionRequest));
    });

    session.setDevicePermissionHandler(() => false);

    session.webRequest.onBeforeRequest(
        { urls: ['<all_urls>', 'ws://*/*', 'wss://*/*'] },
        (details, callback) => {
            if (isAppUrl(details.url)) {
                callback({});
                return;
            }
            callback({ cancel: true });
        },
    );
}

export function hardenWebContents(contents: WebContents): void {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));

    contents.on('will-navigate', (details) => {
        if (!isAppUrl(details.url)) {
            details.preventDefault();
        }
    });

    contents.on('will-redirect', (details) => {
        if (!isAppUrl(details.url)) {
            details.preventDefault();
        }
    });

    contents.on('will-attach-webview', (details) => {
        details.preventDefault();
    });
}
