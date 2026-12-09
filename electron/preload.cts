
import type { IpcRendererEvent } from 'electron';

const VISIBILITY_CHANNEL = 'software-tracker:visibility';

interface VisibilityMessage {
    readonly visible: boolean;
}

interface VisibilityApi {
    onVisibilityChange(listener: (visible: boolean) => void): () => void;
}

function isVisibilityMessage(value: unknown): value is VisibilityMessage {
    return (
        typeof value === 'object' &&
        value !== null &&
        'visible' in value &&
        typeof (value as { visible?: unknown }).visible === 'boolean'
    );
}

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

const api: VisibilityApi = {
    onVisibilityChange(listener: (visible: boolean) => void): () => void {
        if (typeof listener !== 'function') {
            return () => {
            };
        }
        const handler = (_event: IpcRendererEvent, payload: unknown): void => {
            if (!isVisibilityMessage(payload)) {
                return;
            }
            try {
                listener(payload.visible);
            } catch {
            }
        };
        ipcRenderer.on(VISIBILITY_CHANNEL, handler);
        return () => {
            ipcRenderer.removeListener(VISIBILITY_CHANNEL, handler);
        };
    },
};

contextBridge.exposeInMainWorld('softwareTracker', api);
