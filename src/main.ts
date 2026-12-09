
import './styles/main.css';
import {
    CONTRACT_VERSION,
    RENDER_LIMITS,
    TIMING,
    clamp,
    computeCoverCrop,
    type AppState,
    type CameraState,
    type FpsTarget,
    type FrameClock,
    type HandSnapshot,
    type RenderFrame,
    type SessionViewport,
    type VisualConfig,
} from './core/contracts.ts';
import { buildAtomFrame } from './core/geometry.ts';
import { createCameraService } from './core/camera.ts';
import { createHandTracker } from './core/tracking.ts';
import { createFrameLoop } from './core/frame-loop.ts';
import { createAppStore, type AppStoreHandle } from './state/app-state.ts';
import { createConfigStore } from './state/config.ts';
import { createLinesRenderer } from './renderers/lines-2d.ts';
import { createAtomRenderer } from './renderers/atom-3d.ts';
import { createCompositor } from './renderers/compositor.ts';
import { createControlPanel } from './ui/controls.ts';

const WASM_BASE_PATH = '/mediapipe/wasm';
const MODEL_PATH = '/mediapipe/models/hand_landmarker.task';
const VIDEO_HAVE_CURRENT_DATA = 2;
const STALE_FEED_INTERVAL_MS = 100;
const LUMA_SAMPLE_WIDTH = 32;
const LUMA_SAMPLE_HEIGHT = 18;
const LUMA_TARGET = 0.52;
const BRIGHTNESS_MIN = 0.85;
const BRIGHTNESS_MAX = 1.4;
const CONTRAST_MIN = 0.92;
const CONTRAST_MAX = 1.12;
const LUMA_FILTER_EPSILON = 0.008;

function nowMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

interface VisibilityBridge {
    onVisibilityChange(listener: (visible: boolean) => void): () => void;
}

interface RendererErrorDetail {
    readonly code?: string;
    readonly message?: string;
}

function readVisibilityBridge(): VisibilityBridge | null {
    if (typeof window === 'undefined') {
        return null;
    }
    const candidate = (window as unknown as { softwareTracker?: unknown }).softwareTracker;
    if (typeof candidate !== 'object' || candidate === null) {
        return null;
    }
    const listener = (candidate as { onVisibilityChange?: unknown }).onVisibilityChange;
    if (typeof listener !== 'function') {
        return null;
    }
    return candidate as VisibilityBridge;
}

function resolveRoot(): Element {
    const root = document.getElementById('app-root');
    return root ?? document.body;
}

function requireElement<T extends Element>(root: ParentNode, role: string): T {
    const node = root.querySelector<T>(`[data-role="${role}"]`);
    if (node === null) {
        throw new Error(`elemen panggung [data-role="${role}"] tidak ditemukan`);
    }
    return node;
}

function boot(): void {
    const root = resolveRoot();

    const config = createConfigStore();
    const camera = createCameraService();
    const tracker = createHandTracker({
        wasmBasePath: WASM_BASE_PATH,
        modelPath: MODEL_PATH,
    });
    const store = createAppStore({ camera, tracker, config }) as AppStoreHandle;

    const panel = createControlPanel({
        commands: {
            dispatch: (command): void => {
                store.dispatch(command);
            },
        },
    });
    panel.mount(root);

    const stage = requireElement<HTMLElement>(root, 'viewport');
    const videoSlot = requireElement<HTMLElement>(root, 'video-slot');
    const linesCanvas = requireElement<HTMLCanvasElement>(root, 'lines-canvas');
    const atomCanvas = requireElement<HTMLCanvasElement>(root, 'atom-canvas');

    let disposed = false;
    const cleanups: Array<() => void> = [];

    const onRendererError = (event: Event): void => {
        const detail = (event as CustomEvent<RendererErrorDetail | undefined>).detail;
        const code = detail?.code ?? 'webgl';
        stage.dataset['atomError'] = code;
        console.error('[main] renderer atom gagal :', code, detail?.message ?? '');
    };
    atomCanvas.addEventListener('st-renderer-error', onRendererError);
    cleanups.push(() => {
        atomCanvas.removeEventListener('st-renderer-error', onRendererError);
    });

    const lines = createLinesRenderer({ canvas: linesCanvas });
    const atom = createAtomRenderer({ canvas: atomCanvas });
    const compositor = createCompositor({ lines, atom });

    let lastSnapshot: HandSnapshot | null = null;
    let lastVideoTime = -1;
    let hasVideoTime = false;
    let videoFrameId = 0;
    let lastStaleFeedMs = Number.NEGATIVE_INFINITY;
    let lastCameraGeneration = camera.getState().generation;
    let hidden = false;
    let attachedVideo: HTMLVideoElement | null = null;
    let suppressPanelRender = false;
    let inferenceSessionId = 0;
    let inferenceTimer: number | null = null;
    let inferenceRunning = false;
    let luminanceTimer: number | null = null;
    let lastAppliedFpsTarget: FpsTarget | null = null;
    let lastLumaAverage = -1;
    let lastVideoFilter = '';
    let lumaCanvas: HTMLCanvasElement | null = null;
    let lumaContext: CanvasRenderingContext2D | null = null;

    const readViewport = (cameraState: CameraState, visual: VisualConfig): SessionViewport => {
        const width = stage.clientWidth > 0 ? stage.clientWidth : Math.max(0, window.innerWidth);
        const height = stage.clientHeight > 0 ? stage.clientHeight : Math.max(0, window.innerHeight);
        const dpr = clamp(
            window.devicePixelRatio > 0 ? window.devicePixelRatio : 1,
            1,
            RENDER_LIMITS.maxDpr,
        );
        const videoElement = camera.getVideoElement();
        const video =
            videoElement !== null && videoElement.videoWidth > 0 && videoElement.videoHeight > 0
                ? { width: videoElement.videoWidth, height: videoElement.videoHeight }
                : cameraState.video;
        return {
            width,
            height,
            dpr,
            mirror: visual.mirror,
            video,
            crop: computeCoverCrop(video, { width, height }),
        };
    };

    const runInference = (): void => {
        if (disposed || hidden) {
            return;
        }
        const cameraState = camera.getState();
        if (cameraState.status !== 'ready') {
            return;
        }
        const video = camera.getVideoElement();
        if (
            video === null ||
            video.readyState < VIDEO_HAVE_CURRENT_DATA ||
            video.videoWidth <= 0
        ) {
            return;
        }

        const currentTime = video.currentTime;
        if (!hasVideoTime || currentTime !== lastVideoTime) {
            lastVideoTime = currentTime;
            hasVideoTime = true;
            videoFrameId += 1;
            const viewport = readViewport(cameraState, config.getState().visual);
            let snapshot: HandSnapshot | null = null;
            try {
                snapshot = tracker.detect(
                    video,
                    viewport,
                    inferenceSessionId,
                    videoFrameId,
                    nowMs(),
                );
            } catch {
                snapshot = null;
            }
            lastSnapshot = snapshot;
            store.setSnapshot(snapshot);
            return;
        }

        const time = nowMs();
        if (
            lastSnapshot !== null &&
            time - lastSnapshot.timestampMs > TIMING.snapshotFreshMs &&
            time - lastStaleFeedMs >= STALE_FEED_INTERVAL_MS
        ) {
            lastStaleFeedMs = time;
            suppressPanelRender = true;
            try {
                store.setSnapshot(lastSnapshot);
            } finally {
                suppressPanelRender = false;
            }
        }
    };

    const sampleLuminance = (): void => {
        if (disposed || hidden) {
            return;
        }
        const cameraState = camera.getState();
        if (cameraState.status !== 'ready') {
            return;
        }
        const video = camera.getVideoElement();
        if (
            video === null ||
            video.readyState < VIDEO_HAVE_CURRENT_DATA ||
            video.videoWidth <= 0
        ) {
            return;
        }
        try {
            if (lumaCanvas === null || lumaContext === null) {
                lumaCanvas = document.createElement('canvas');
                lumaCanvas.width = LUMA_SAMPLE_WIDTH;
                lumaCanvas.height = LUMA_SAMPLE_HEIGHT;
                lumaContext = lumaCanvas.getContext('2d', { willReadFrequently: true });
                if (lumaContext === null) {
                    return;
                }
            }
            lumaContext.drawImage(video, 0, 0, LUMA_SAMPLE_WIDTH, LUMA_SAMPLE_HEIGHT);
            const pixels = lumaContext.getImageData(
                0,
                0,
                LUMA_SAMPLE_WIDTH,
                LUMA_SAMPLE_HEIGHT,
            ).data;
            let sum = 0;
            for (let index = 0; index + 3 < pixels.length; index += 4) {
                sum +=
                    (pixels[index] ?? 0) * 0.2126 +
                    (pixels[index + 1] ?? 0) * 0.7152 +
                    (pixels[index + 2] ?? 0) * 0.0722;
            }
            const average = sum / (LUMA_SAMPLE_WIDTH * LUMA_SAMPLE_HEIGHT) / 255;
            if (
                lastLumaAverage >= 0 &&
                Math.abs(average - lastLumaAverage) < LUMA_FILTER_EPSILON
            ) {
                return;
            }
            lastLumaAverage = average;
            const brightness = clamp(
                1 + (LUMA_TARGET - average) * 0.9,
                BRIGHTNESS_MIN,
                BRIGHTNESS_MAX,
            );
            const contrast = clamp(
                1 + (LUMA_TARGET - average) * 0.32,
                CONTRAST_MIN,
                CONTRAST_MAX,
            );
            const filterValue = `brightness(${brightness.toFixed(3)}) contrast(${contrast.toFixed(3)})`;
            if (filterValue !== lastVideoFilter) {
                lastVideoFilter = filterValue;
                video.style.filter = filterValue;
            }
        } catch {
        }
    };

    const nextInferenceDelayMs = (elapsedMs: number): number => {
        const frameMs = 1000 / (lastAppliedFpsTarget ?? 60);
        if (elapsedMs >= frameMs) {
            return Math.max(4, frameMs * 0.35);
        }
        return Math.max(1, frameMs - elapsedMs);
    };

    const scheduleInference = (delayMs: number): void => {
        if (disposed || hidden) {
            return;
        }
        if (inferenceTimer !== null) {
            window.clearTimeout(inferenceTimer);
        }
        inferenceTimer = window.setTimeout(() => {
            inferenceTimer = null;
            if (disposed || hidden) {
                return;
            }
            const startedAt = nowMs();
            inferenceRunning = true;
            try {
                runInference();
            } catch (error) {
                console.error('[main] inferensi gagal', error);
            } finally {
                inferenceRunning = false;
            }
            scheduleInference(nextInferenceDelayMs(nowMs() - startedAt));
        }, delayMs);
    };

    const startSchedulers = (): void => {
        const fpsTarget: FpsTarget = config.getState().visual.fpsTarget === 30 ? 30 : 60;
        if (fpsTarget !== lastAppliedFpsTarget) {
            if (inferenceTimer !== null) {
                window.clearTimeout(inferenceTimer);
                inferenceTimer = null;
            }
            lastAppliedFpsTarget = fpsTarget;
            hasVideoTime = false;
            lastVideoTime = -1;
            lastStaleFeedMs = Number.NEGATIVE_INFINITY;
            void camera.applyFrameRate(fpsTarget).catch(() => undefined);
        }
        if (inferenceTimer === null && !inferenceRunning) {
            scheduleInference(0);
        }
        if (luminanceTimer === null) {
            luminanceTimer = window.setInterval(sampleLuminance, TIMING.luminanceSampleMs);
            sampleLuminance();
        }
    };

    const stopSchedulers = (): void => {
        if (inferenceTimer !== null) {
            window.clearTimeout(inferenceTimer);
            inferenceTimer = null;
        }
        lastAppliedFpsTarget = null;
        lastLumaAverage = -1;
        lastVideoFilter = '';
        if (luminanceTimer !== null) {
            window.clearInterval(luminanceTimer);
            luminanceTimer = null;
        }
        const video = camera.getVideoElement();
        if (video !== null) {
            video.style.filter = '';
        }
    };

    const computeFrame = (clock: FrameClock): RenderFrame => {
        const cameraState = camera.getState();
        const configState = config.getState();
        const viewport = readViewport(cameraState, configState.visual);

        const state = store.getState();
        const atomFrame = buildAtomFrame({
            gesture: state.gesture,
            viewport,
            clock,
            atomScale: state.config.gesture.atomScale,
        });

        return {
            contractVersion: CONTRACT_VERSION,
            clock,
            viewport,
            snapshot: lastSnapshot,
            camera: state.camera,
            gesture: state.gesture,
            atom: atomFrame,
            interaction: state.interaction,
            mode: state.mode,
            visual: state.config.visual,
        };
    };

    const loop = createFrameLoop({
        computeFrame,
        targetFps: config.getState().visual.fpsTarget,
    });

    const attachVideo = (): void => {
        const video = camera.getVideoElement();
        if (video === null || video.parentElement === videoSlot) {
            return;
        }
        if (attachedVideo !== null && attachedVideo !== video) {
            attachedVideo.removeEventListener('loadedmetadata', onVideoMetadata);
        }
        videoSlot.replaceChildren(video);
        video.addEventListener('loadedmetadata', onVideoMetadata);
        attachedVideo = video;
        cleanups.push(() => {
            attachedVideo?.removeEventListener('loadedmetadata', onVideoMetadata);
            attachedVideo = null;
        });
    };

    const onVideoMetadata = (): void => {
        if (disposed) {
            return;
        }
        compositor.resize(readViewport(camera.getState(), config.getState().visual));
    };

    const syncLoop = (state: AppState): void => {
        loop.setTargetFps(state.config.visual.fpsTarget);
        const shouldRun = !hidden && state.camera.status === 'ready';
        if (shouldRun) {
            if (!loop.isRunning()) {
                hasVideoTime = false;
                lastVideoTime = -1;
                inferenceSessionId += 1;
                lastStaleFeedMs = Number.NEGATIVE_INFINITY;
                loop.start();
            }
            startSchedulers();
            return;
        }
        if (loop.isRunning()) {
            loop.stop();
        }
        stopSchedulers();
        lines.clear();
        atom.clear();
    };

    const applyCameraClock = (state: AppState): void => {
        if (state.camera.generation !== lastCameraGeneration || state.camera.status !== 'ready') {
            lastCameraGeneration = state.camera.generation;
            lastSnapshot = null;
            hasVideoTime = false;
            lastVideoTime = -1;
            videoFrameId = 0;
            lastStaleFeedMs = Number.NEGATIVE_INFINITY;
            lastLumaAverage = -1;
            lastVideoFilter = '';
        }
    };

    const unsubscribeStore = store.subscribe((state) => {
        if (disposed) {
            return;
        }
        attachVideo();
        applyCameraClock(state);
        if (!suppressPanelRender) {
            panel.render(state);
        }
        syncLoop(state);
    });

    const unsubscribeLoop = loop.subscribe((frame) => {
        if (disposed) {
            return;
        }
        compositor.render(frame);
    });

    const onResize = (): void => {
        if (disposed) {
            return;
        }
        compositor.resize(readViewport(camera.getState(), config.getState().visual));
        panel.render(store.getState());
    };
    window.addEventListener('resize', onResize);
    cleanups.push(() => {
        window.removeEventListener('resize', onResize);
    });

    const setHidden = (nextHidden: boolean): void => {
        if (disposed || nextHidden === hidden) {
            return;
        }
        hidden = nextHidden;
        const video = camera.getVideoElement();
        if (nextHidden) {
            if (loop.isRunning()) {
                loop.stop();
            }
            stopSchedulers();
            lines.clear();
            atom.clear();
            if (video !== null) {
                try {
                    video.pause();
                } catch {
                }
            }
            store.resetGesture();
            lastSnapshot = null;
            hasVideoTime = false;
            lastVideoTime = -1;
            panel.render(store.getState());
            return;
        }
        store.resetGesture();
        lastSnapshot = null;
        hasVideoTime = false;
        lastVideoTime = -1;
        lastStaleFeedMs = Number.NEGATIVE_INFINITY;
        if (video !== null) {
            void video.play().catch(() => undefined);
        }
        if (camera.getState().status === 'ready') {
            inferenceSessionId += 1;
            loop.start();
            startSchedulers();
        }
        panel.render(store.getState());
    };

    const bridge = readVisibilityBridge();
    if (bridge !== null) {
        const unsubscribe = bridge.onVisibilityChange((visible) => {
            setHidden(!visible);
        });
        cleanups.push(unsubscribe);
    } else if (typeof document !== 'undefined') {
        const onVisibility = (): void => {
            setHidden(document.visibilityState === 'hidden');
        };
        document.addEventListener('visibilitychange', onVisibility);
        cleanups.push(() => {
            document.removeEventListener('visibilitychange', onVisibility);
        });
    }

    const shutdown = (): void => {
        if (disposed) {
            return;
        }
        disposed = true;
        for (const cleanup of cleanups) {
            try {
                cleanup();
            } catch {
            }
        }
        cleanups.length = 0;
        unsubscribeStore();
        unsubscribeLoop();
        loop.stop();
        stopSchedulers();
        panel.dispose();
        compositor.dispose();
        store.dispose();
    };
    window.addEventListener('pagehide', shutdown, { once: true });

    panel.render(store.getState());
    attachVideo();
    if (camera.getState().status === 'ready') {
        loop.start();
        startSchedulers();
    }
}

if (typeof document !== 'undefined') {
    try {
        boot();
    } catch (error) {
        console.error('[main] composition root gagal', error);
    }
}
