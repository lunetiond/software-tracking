
import { join } from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import {
    APP_ENTRY_URL,
    VISIBILITY_CHANNEL,
    hardenSession,
    hardenWebContents,
    registerAppProtocol,
    registerSchemePrivileges,
    type VisibilityMessage,
} from './security.cjs';

const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 720;
const WINDOW_MIN_WIDTH = 800;
const WINDOW_MIN_HEIGHT = 600;
const WINDOW_BACKGROUND = '#141414';

let mainWindow: BrowserWindow | null = null;

function distDirectory(): string {
    return join(__dirname, '..', 'dist');
}

function preloadPath(): string {
    return join(__dirname, 'preload.cjs');
}

function sendVisibility(window: BrowserWindow, visible: boolean): void {
    const contents = window.webContents;
    if (contents.isDestroyed()) {
        return;
    }
    const message: VisibilityMessage = { visible };
    contents.send(VISIBILITY_CHANNEL, message);
}

function createWindow(): BrowserWindow {
    const window = new BrowserWindow({
        width: WINDOW_WIDTH,
        height: WINDOW_HEIGHT,
        minWidth: WINDOW_MIN_WIDTH,
        minHeight: WINDOW_MIN_HEIGHT,
        show: false,
        title: 'software-tracker',
        backgroundColor: WINDOW_BACKGROUND,
        autoHideMenuBar: true,
        webPreferences: {
            preload: preloadPath(),
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInWorker: false,
            nodeIntegrationInSubFrames: false,
            webviewTag: false,
            webSecurity: true,
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            enableWebSQL: false,
            spellcheck: false,
        },
    });

    window.once('ready-to-show', () => {
        window.show();
        sendVisibility(window, true);
    });

    window.on('minimize', () => {
        sendVisibility(window, false);
    });
    window.on('restore', () => {
        sendVisibility(window, true);
    });
    window.on('hide', () => {
        sendVisibility(window, false);
    });
    window.on('show', () => {
        sendVisibility(window, true);
    });
    window.on('closed', () => {
        if (mainWindow === window) {
            mainWindow = null;
        }
    });

    window.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {
    });

    void window.loadURL(APP_ENTRY_URL).catch((error: unknown) => {
        console.error('[main] gagal memuat renderer', error);
    });

    return window;
}

registerSchemePrivileges();

app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() === 'window') {
        hardenWebContents(contents);
    }
});

app
    .whenReady()
    .then(() => {
        hardenSession(session.defaultSession);
        registerAppProtocol(distDirectory());
        mainWindow = createWindow();

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                mainWindow = createWindow();
            }
        });
    })
    .catch((error: unknown) => {
        console.error('[main] inisialisasi gagal', error);
        app.quit();
    });

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});
