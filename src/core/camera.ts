
import {
    type CameraDevice,
    type CameraError,
    type CameraErrorCode,
    type CameraService,
    type CameraServiceDeps,
    type CameraState,
    type FpsTarget,
    type Listener,
    type Unsubscribe,
} from '../core/contracts.ts';

function nowMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

function getMediaDevices(): MediaDevices | null {
    if (typeof navigator === 'undefined' || navigator.mediaDevices === undefined) {
        return null;
    }
    return navigator.mediaDevices;
}

function toCameraError(error: unknown): CameraError {
    const detail = error instanceof Error ? error.message : String(error);
    const name = error instanceof Error ? error.name : '';
    let code: CameraErrorCode = 'unknown';
    let message = 'gagal membuka kamera';
    let recoverable = true;
    switch (name) {
        case 'NotAllowedError':
        case 'SecurityError':
            code = 'permission';
            message = 'izin kamera ditolak';
            break;
        case 'NotFoundError':
            code = 'not-found';
            message = 'kamera tidak ditemukan';
            break;
        case 'NotReadableError':
        case 'TrackStartError':
        case 'AbortError':
            code = 'busy';
            message = 'kamera sedang dipakai aplikasi lain';
            break;
        case 'OverconstrainedError':
        case 'ConstraintNotSatisfiedError':
        case 'TypeError':
            code = 'constraint';
            message = 'kamera tidak mendukung konfigurasi ini';
            break;
        default:
            code = 'unknown';
            message = 'gagal membuka kamera';
            recoverable = true;
            break;
    }
    return { code, message, detail: detail.length > 0 ? detail : null, recoverable, atMs: nowMs() };
}

function initialCameraState(): CameraState {
    return {
        status: 'off',
        generation: 0,
        activeDeviceId: null,
        devices: [],
        video: { width: 0, height: 0 },
        error: null,
        updatedAtMs: nowMs(),
    };
}

function isConstraintRejection(error: unknown): boolean {
    if (!(error instanceof Error)) {
        return false;
    }
    return (
        error.name === 'OverconstrainedError' ||
        error.name === 'ConstraintNotSatisfiedError' ||
        error.name === 'TypeError'
    );
}

async function readStream(
    media: MediaDevices,
    wantedDeviceId: string | null,
): Promise<MediaStream> {
    const baseVideo: MediaTrackConstraints =
        wantedDeviceId !== null ? { deviceId: { exact: wantedDeviceId } } : {};
    try {
        return await media.getUserMedia({
            audio: false,
            video: { ...baseVideo, frameRate: { ideal: 60 } },
        });
    } catch (error) {
        if (!isConstraintRejection(error)) {
            throw error;
        }
        try {
            return await media.getUserMedia({ audio: false, video: baseVideo });
        } catch (fallbackError) {
            if (!isConstraintRejection(fallbackError) || wantedDeviceId === null) {
                throw fallbackError;
            }
            return await media.getUserMedia({ audio: false, video: true });
        }
    }
}

function waitForVideoReady(video: HTMLVideoElement, timeoutMs: number): Promise<void> {
    if (video.readyState >= 1 && video.videoWidth > 0) {
        return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const cleanup = (): void => {
            video.removeEventListener('loadedmetadata', onReady);
            video.removeEventListener('error', onError);
            if (timer !== null) {
                clearTimeout(timer);
            }
        };
        const onReady = (): void => {
            cleanup();
            resolve();
        };
        const onError = (): void => {
            cleanup();
            reject(new Error('video kamera gagal dimuat'));
        };
        video.addEventListener('loadedmetadata', onReady);
        video.addEventListener('error', onError);
        timer = setTimeout(() => {
            cleanup();
            reject(new Error('video kamera tidak siap (timeout)'));
        }, timeoutMs);
    });
}

export function createCameraService(deps: CameraServiceDeps = {}): CameraService {
    let state: CameraState = initialCameraState();
    const listeners = new Set<Listener<CameraState>>();
    let videoElement: HTMLVideoElement | null = null;
    let currentStream: MediaStream | null = null;
    let startPromise: Promise<void> | null = null;
    let generation = 0;
    let disposed = false;
    let lastDevicesSignature = '';

    const emit = (): void => {
        for (const listener of [...listeners]) {
            try {
                listener(state);
            } catch {
            }
        }
    };

    const setState = (patch: Partial<CameraState>): void => {
        state = { ...state, ...patch, updatedAtMs: nowMs() };
        emit();
    };

    const ensureVideoElement = (): HTMLVideoElement => {
        if (videoElement === null) {
            const element = document.createElement('video');
            element.muted = true;
            element.playsInline = true;
            element.autoplay = true;
            element.setAttribute('playsinline', '');
            videoElement = element;
        }
        return videoElement;
    };

    const cleanupStream = (): void => {
        if (currentStream !== null) {
            for (const track of currentStream.getTracks()) {
                try {
                    track.stop();
                } catch {
                }
            }
            currentStream = null;
        }
        if (videoElement !== null) {
            try {
                videoElement.srcObject = null;
            } catch {
            }
        }
    };

    const notifyDevices = (devices: readonly CameraDevice[]): void => {
        const signature = devices.map((device) => `${device.deviceId}:${device.label}`).join('|');
        if (signature === lastDevicesSignature) {
            return;
        }
        lastDevicesSignature = signature;
        if (deps.onDevicesChanged !== undefined) {
            try {
                deps.onDevicesChanged(devices);
            } catch {
            }
        }
    };

    const listVideoDevices = async (media: MediaDevices): Promise<readonly CameraDevice[]> => {
        try {
            const found = await media.enumerateDevices();
            const seen = new Set<string>();
            const devices: CameraDevice[] = [];
            let index = 0;
            for (const device of found) {
                if (device.kind !== 'videoinput') {
                    continue;
                }
                if (seen.has(device.deviceId)) {
                    continue;
                }
                seen.add(device.deviceId);
                index += 1;
                devices.push({
                    deviceId: device.deviceId,
                    label: device.label.length > 0 ? device.label : `kamera ${index}`,
                });
            }
            return devices;
        } catch {
            return state.devices;
        }
    };

    const attachTrackEnded = (track: MediaStreamTrack, gen: number): void => {
        track.addEventListener('ended', () => {
            if (disposed || gen !== generation) {
                return;
            }
            cleanupStream();
            setState({
                status: 'error',
                activeDeviceId: null,
                error: {
                    code: 'not-found',
                    message: 'kamera terlepas',
                    detail: null,
                    recoverable: true,
                    atMs: nowMs(),
                },
            });
        });
    };

    const runStart = async (gen: number): Promise<void> => {
        const media = getMediaDevices();
        if (media === null) {
            if (gen === generation) {
                startPromise = null;
                setState({ status: 'error', error: toCameraError(new Error('mediaDevices tidak tersedia')) });
            }
            return;
        }
        try {
            const devices = await listVideoDevices(media);
            if (gen !== generation || disposed) {
                return;
            }
            setState({ devices });
            notifyDevices(devices);

            const wantedDeviceId = state.activeDeviceId;
            const stream = await readStream(media, wantedDeviceId);
            if (gen !== generation || disposed) {
                for (const track of stream.getTracks()) {
                    track.stop();
                }
                return;
            }
            currentStream = stream;

            const video = ensureVideoElement();
            video.srcObject = stream;
            await waitForVideoReady(video, 10_000);
            if (gen !== generation || disposed) {
                cleanupStream();
                return;
            }
            try {
                await video.play();
            } catch {
            }
            if (gen !== generation || disposed) {
                cleanupStream();
                return;
            }

            const videoTrack = stream.getVideoTracks()[0];
            const settings = videoTrack !== undefined ? videoTrack.getSettings() : undefined;
            const activeDeviceId = settings?.deviceId ?? wantedDeviceId ?? null;
            if (videoTrack !== undefined) {
                attachTrackEnded(videoTrack, gen);
            }

            const refreshed = await listVideoDevices(media);
            if (gen !== generation || disposed) {
                return;
            }
            startPromise = null;
            setState({
                status: 'ready',
                activeDeviceId,
                devices: refreshed.length > 0 ? refreshed : devices,
                video: { width: video.videoWidth || 0, height: video.videoHeight || 0 },
                error: null,
            });
            notifyDevices(refreshed.length > 0 ? refreshed : devices);
        } catch (error) {
            if (gen !== generation || disposed) {
                return;
            }
            startPromise = null;
            cleanupStream();
            setState({ status: 'error', activeDeviceId: null, error: toCameraError(error) });
        }
    };

    const start = (): Promise<void> => {
        if (disposed) {
            return Promise.resolve();
        }
        if (state.status === 'ready') {
            return Promise.resolve();
        }
        if (startPromise !== null) {
            return startPromise;
        }
        generation += 1;
        const gen = generation;
        setState({ status: 'starting', generation: gen, error: null });
        startPromise = runStart(gen);
        return startPromise;
    };

    const stop = (): void => {
        if (disposed) {
            return;
        }
        generation += 1;
        startPromise = null;
        cleanupStream();
        setState({
            status: 'off',
            generation,
            activeDeviceId: null,
            error: null,
        });
    };

    const cycleSource = async (): Promise<void> => {
        if (disposed) {
            return;
        }
        const list = state.devices;
        if (list.length <= 1) {
            return;
        }
        const currentIndex = list.findIndex((device) => device.deviceId === state.activeDeviceId);
        const next = list[(currentIndex + 1) % list.length];
        if (next === undefined) {
            return;
        }
        stop();
        state = { ...state, activeDeviceId: next.deviceId };
        await start();
    };

    const applyFrameRate = async (fps: FpsTarget): Promise<void> => {
        if (disposed) {
            return;
        }
        const stream = currentStream;
        if (stream === null) {
            return;
        }
        const track = stream.getVideoTracks()[0];
        if (track === undefined) {
            return;
        }
        const target = fps === 30 ? 30 : 60;
        try {
            await track.applyConstraints({ frameRate: { ideal: target, max: target } });
            return;
        } catch {
        }
        try {
            await track.applyConstraints({ frameRate: { ideal: target } });
        } catch {
        }
    };

    const subscribe = (listener: Listener<CameraState>): Unsubscribe => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    };

    const dispose = (): void => {
        if (disposed) {
            return;
        }
        disposed = true;
        generation += 1;
        startPromise = null;
        cleanupStream();
        listeners.clear();
        videoElement = null;
    };

    return {
        getState: () => state,
        start,
        stop,
        cycleSource,
        getVideoElement: () => videoElement,
        applyFrameRate,
        dispose,
        subscribe,
    };
}
