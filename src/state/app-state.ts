
import {
    CONTRACT_VERSION,
    RENDER_LIMITS,
    TIMING,
    clamp,
    computeCoverCrop,
    type AppCommand,
    type AppMode,
    type AppState,
    type AppStore,
    type AppStoreDeps,
    type CameraError,
    type CameraErrorCode,
    type CameraState,
    type GestureState,
    type HandSnapshot,
    type Listener,
    type SessionViewport,
    type UiState,
    type Unsubscribe,
} from '../core/contracts.ts';
import { createGestureMachine } from '../core/gestures.ts';
import {
    buildInteractionFrame,
    createInteractionState,
    INACTIVE_INTERACTION_FRAME,
    type InteractionState,
} from '../core/geometry.ts';

const DEFAULT_VIEWPORT: SessionViewport = {
    width: 0,
    height: 0,
    dpr: 1,
    mirror: true,
    video: { width: 0, height: 0 },
    crop: { scale: 1, offsetX: 0, offsetY: 0 },
};

function nowMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

function toCameraErrorFromTracker(error: unknown): CameraError {
    const detail = error instanceof Error ? error.message : String(error);
    const rawCode =
        typeof error === 'object' && error !== null && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined;
    let code: CameraErrorCode = 'unknown';
    let message = 'inisialisasi pelacakan gagal';
    if (rawCode === 'model-wasm') {
        code = 'model-wasm';
        message = 'aset model tangan gagal dimuat';
    } else if (rawCode === 'webgl') {
        code = 'webgl';
        message = 'webgl tidak tersedia untuk inferensi';
    }
    return { code, message, detail, recoverable: true, atMs: nowMs() };
}

function fallbackViewport(camera: CameraState, mirror: boolean): SessionViewport {
    if (typeof window === 'undefined') {
        return { ...DEFAULT_VIEWPORT, mirror, video: camera.video };
    }
    const width = window.innerWidth > 0 ? window.innerWidth : 0;
    const height = window.innerHeight > 0 ? window.innerHeight : 0;
    const dpr = clamp(window.devicePixelRatio > 0 ? window.devicePixelRatio : 1, 1, RENDER_LIMITS.maxDpr);
    return {
        width,
        height,
        dpr,
        mirror,
        video: camera.video,
        crop: computeCoverCrop(camera.video, { width, height }),
    };
}

function countHands(snapshot: HandSnapshot | null): number {
    if (snapshot === null) {
        return 0;
    }
    let count = 0;
    if (snapshot.left !== null && snapshot.left.status !== 'lost') {
        count += 1;
    }
    if (snapshot.right !== null && snapshot.right.status !== 'lost') {
        count += 1;
    }
    return count;
}

export interface AppStoreHandle extends AppStore {
    resetGesture(): void;
}

export function createAppStore(deps: AppStoreDeps): AppStore {
    const { camera, tracker, config } = deps;
    const machine = createGestureMachine();
    const listeners = new Set<Listener<AppState>>();

    let ui: UiState = { hudHidden: false, drawerOpen: false };
    let latestSnapshot: HandSnapshot | null = null;
    let lastViewport: SessionViewport | null = null;
    let gesture: GestureState;
    let state: AppState;
    let errorOverride: CameraError | null = null;
    let startToken = 0;
    let disposed = false;
    let syntheticFrameId = 0;
    let lastCameraGeneration = -1;
    let interactionState: InteractionState = createInteractionState();

    const readCamera = (): CameraState => {
        const raw = camera.getState();
        if (errorOverride !== null && raw.status !== 'ready' && raw.error === null) {
            return { ...raw, status: 'error', error: errorOverride };
        }
        return raw;
    };

    const buildState = (now: number): AppState => {
        const cameraState = readCamera();
        const configState = config.getState();
        const viewport =
            latestSnapshot?.viewport ??
            lastViewport ??
            fallbackViewport(cameraState, configState.visual.mirror);

        if (latestSnapshot !== null) {
            lastViewport = latestSnapshot.viewport;
            gesture = machine.update(latestSnapshot, latestSnapshot.viewport, configState.gesture, now);
        } else if (cameraState.status === 'ready') {
            syntheticFrameId += 1;
            const empty: HandSnapshot = {
                contractVersion: CONTRACT_VERSION,
                sessionId: cameraState.generation,
                frameId: syntheticFrameId,
                videoFrameId: 0,
                timestampMs: now,
                inferenceMs: 0,
                viewport,
                left: null,
                right: null,
            };
            lastViewport = viewport;
            gesture = machine.update(empty, viewport, configState.gesture, now);
        } else {
            gesture = machine.update(null, viewport, configState.gesture, now);
        }

        const interaction = buildInteractionFrame({
            snapshot: latestSnapshot,
            state: interactionState,
        });
        interactionState = interaction.state;

        const mode: AppMode = interaction.frame.shape.active
            ? 'polygon'
            : gesture.progress > 0
                ? 'atom'
                : 'tracking';
        return {
            camera: cameraState,
            config: configState,
            ui,
            gesture,
            mode,
            hands: countHands(latestSnapshot),
            interaction: interaction.frame,
        };
    };

    const emit = (): void => {
        for (const listener of [...listeners]) {
            try {
                listener(state);
            } catch {
            }
        }
    };

    const rebuild = (now: number): void => {
        state = buildState(now);
        emit();
    };

    const onCamera = (next: CameraState): void => {
        if (disposed) {
            return;
        }
        if (next.generation !== lastCameraGeneration || next.status !== 'ready') {
            latestSnapshot = null;
            machine.reset();
            interactionState = createInteractionState();
        }
        lastCameraGeneration = next.generation;
        if (next.status === 'ready' || next.error !== null) {
            errorOverride = null;
        }
        rebuild(nowMs());
    };

    const onConfig = (): void => {
        if (disposed) {
            return;
        }
        rebuild(nowMs());
    };

    const unsubscribeCamera = camera.subscribe(onCamera);
    const unsubscribeConfig = config.subscribe(onConfig);

    const startCamera = async (): Promise<void> => {
        startToken += 1;
        const token = startToken;
        errorOverride = null;
        rebuild(nowMs());
        try {
            await tracker.init();
            if (disposed || token !== startToken) {
                return;
            }
            await camera.start();
        } catch (error) {
            if (disposed || token !== startToken) {
                return;
            }
            errorOverride = toCameraErrorFromTracker(error);
            rebuild(nowMs());
        }
    };

    const stopCamera = (): void => {
        startToken += 1;
        errorOverride = null;
        latestSnapshot = null;
        tracker.reset();
        machine.reset();
        interactionState = createInteractionState();
        camera.stop();
        rebuild(nowMs());
    };

    const cycleCamera = async (): Promise<void> => {
        startToken += 1;
        const token = startToken;
        errorOverride = null;
        latestSnapshot = null;
        tracker.reset();
        machine.reset();
        interactionState = createInteractionState();
        rebuild(nowMs());
        try {
            await camera.cycleSource();
        } catch (error) {
            if (disposed || token !== startToken) {
                return;
            }
            errorOverride = toCameraErrorFromTracker(error);
            rebuild(nowMs());
        }
    };

    const dispatch = (command: AppCommand): void => {
        if (disposed) {
            return;
        }
        switch (command.type) {
            case 'camera.start':
                void startCamera();
                break;
            case 'camera.stop':
                stopCamera();
                break;
            case 'camera.cycle-source':
                void cycleCamera();
                break;
            case 'config.patch':
                config.patch(command.patch);
                break;
            case 'config.select-preset':
                config.selectPreset(command.presetId);
                break;
            case 'config.cycle-preset':
                config.cyclePreset();
                break;
            case 'config.set-path-color':
                config.setPathColor(command.pathId, command.hex);
                break;
            case 'config.reset':
                config.reset();
                break;
            case 'view.toggle-mirror':
                config.toggleMirror();
                break;
            case 'view.cycle-dim':
                config.cycleDim();
                break;
            case 'view.toggle-fx':
                config.toggleFx();
                break;
            case 'ui.toggle-hud':
                ui = { ...ui, hudHidden: !ui.hudHidden };
                rebuild(nowMs());
                break;
            case 'ui.toggle-drawer':
                ui = { ...ui, drawerOpen: !ui.drawerOpen };
                rebuild(nowMs());
                break;
            default:
                break;
        }
    };

    const setSnapshot = (snapshot: HandSnapshot | null): void => {
        if (disposed) {
            return;
        }
        const now = nowMs();
        if (
            snapshot !== null &&
            snapshot === latestSnapshot &&
            now - snapshot.timestampMs < TIMING.snapshotFreshMs
        ) {
            return;
        }
        latestSnapshot = snapshot;
        if (snapshot !== null) {
            lastViewport = snapshot.viewport;
        }
        rebuild(now);
    };

    const resetGesture = (): void => {
        if (disposed) {
            return;
        }
        latestSnapshot = null;
        tracker.reset();
        machine.reset();
        interactionState = createInteractionState();
        rebuild(nowMs());
    };

    const subscribe = (listener: Listener<AppState>): Unsubscribe => {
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
        unsubscribeCamera();
        unsubscribeConfig();
        listeners.clear();
        machine.reset();
        latestSnapshot = null;
        tracker.dispose();
        camera.dispose();
    };

    const initialCamera = readCamera();
    gesture = machine.update(
        null,
        fallbackViewport(initialCamera, config.getState().visual.mirror),
        config.getState().gesture,
        nowMs(),
    );
    state = {
        camera: initialCamera,
        config: config.getState(),
        ui,
        gesture,
        mode: 'tracking',
        hands: 0,
        interaction: INACTIVE_INTERACTION_FRAME,
    };

    const handle: AppStoreHandle = {
        getState: () => state,
        dispatch,
        setSnapshot,
        resetGesture,
        dispose,
        subscribe,
    };
    return handle;
}
