
import test from 'node:test';
import assert from 'node:assert/strict';
import type {
    CameraService,
    CameraState,
    HandSnapshot,
    HandTracker,
    Listener,
    Unsubscribe,
} from '../../src/core/contracts.ts';
import { createAppStore } from '../../src/state/app-state.ts';
import { createConfigStore } from '../../src/state/config.ts';
import { makeValidSnapshot } from './fixtures.ts';

interface FakeCamera extends CameraService {
    readonly counts: { started: number; stopped: number; cycled: number; disposed: number };
}

interface FakeTracker extends HandTracker {
    readonly counts: { init: number; reset: number; disposed: number };
}

class TrackerInitError extends Error {
    readonly code: string;

    constructor(code: string) {
        super('init gagal');
        this.name = 'TrackerInitError';
        this.code = code;
    }
}

function createFakeCamera(): FakeCamera {
    let state: CameraState = {
        status: 'off',
        generation: 0,
        activeDeviceId: null,
        devices: [],
        video: { width: 0, height: 0 },
        error: null,
        updatedAtMs: 0,
    };
    const listeners = new Set<Listener<CameraState>>();
    const counts = { started: 0, stopped: 0, cycled: 0, disposed: 0 };

    const update = (next: CameraState): void => {
        state = next;
        for (const listener of [...listeners]) {
            listener(state);
        }
    };

    return {
        counts,
        getState: () => state,
        async start() {
            counts.started += 1;
            update({
                ...state,
                status: 'ready',
                generation: state.generation + 1,
                video: { width: 1280, height: 720 },
                error: null,
                updatedAtMs: 1,
            });
        },
        stop() {
            counts.stopped += 1;
            update({
                ...state,
                status: 'off',
                generation: state.generation + 1,
                activeDeviceId: null,
                video: { width: 0, height: 0 },
                updatedAtMs: 2,
            });
        },
        async cycleSource() {
            counts.cycled += 1;
            update({
                ...state,
                status: 'ready',
                generation: state.generation + 1,
                video: { width: 1280, height: 720 },
                error: null,
                updatedAtMs: 3,
            });
        },
        getVideoElement: () => null,
        applyFrameRate() {
            return Promise.resolve();
        },
        dispose() {
            counts.disposed += 1;
        },
        subscribe(listener: Listener<CameraState>): Unsubscribe {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

function createFakeTracker(initImpl: () => Promise<void> = async () => undefined): FakeTracker {
    const counts = { init: 0, reset: 0, disposed: 0 };
    return {
        counts,
        async init() {
            counts.init += 1;
            await initImpl();
        },
        detect: () => null,
        reset() {
            counts.reset += 1;
        },
        dispose() {
            counts.disposed += 1;
        },
    };
}

function createConfig() {
    return createConfigStore({ storage: null });
}

async function flushAsyncWork(): Promise<void> {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
}

function nowFresh(): number {
    return typeof performance === 'undefined' ? Date.now() : performance.now();
}

test('state awal : kamera mati dan gestur nonaktif', () => {
    const store = createAppStore({
        camera: createFakeCamera(),
        tracker: createFakeTracker(),
        config: createConfig(),
    });

    const state = store.getState();
    assert.equal(state.camera.status, 'off');
    assert.equal(state.gesture.phase, 'tracking');
    assert.equal(state.gesture.progress, 0);
    assert.deepEqual(state.gesture.reasons, ['camera-inactive']);
    assert.equal(state.mode, 'tracking');
    assert.equal(state.ui.hudHidden, false);
    assert.equal(state.ui.drawerOpen, false);

    store.dispose();
});

test('camera.start menyiapkan tracker lalu menghasilkan snapshot kosong segar', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker();
    const store = createAppStore({ camera, tracker, config: createConfig() });

    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();

    assert.equal(tracker.counts.init, 1);
    assert.equal(camera.counts.started, 1);

    const ready = store.getState();
    assert.equal(ready.camera.status, 'ready');
    assert.equal(ready.gesture.phase, 'tracking');
    assert.deepEqual(ready.gesture.reasons, ['missing-hand']);
    assert.equal(ready.mode, 'tracking');
    assert.equal(ready.hands, 0);

    const snapshot: HandSnapshot = makeValidSnapshot(nowFresh());
    store.setSnapshot(snapshot);
    const armed = store.getState();
    assert.equal(armed.gesture.phase, 'arming');
    assert.equal(armed.gesture.valid, true);
    assert.equal(armed.gesture.metrics.palmDistancePx, 500);
    assert.equal(armed.gesture.metrics.palmCenter.x, 500);
    assert.equal(armed.hands, 2);

    store.dispose();
});

test('perintah ui, view, dan config disalurkan tanpa menyalakan ulang kamera', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker();
    const store = createAppStore({ camera, tracker, config: createConfig() });

    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();

    store.dispatch({ type: 'ui.toggle-hud' });
    assert.equal(store.getState().ui.hudHidden, true);
    store.dispatch({ type: 'ui.toggle-drawer' });
    assert.equal(store.getState().ui.drawerOpen, true);

    const mirrorBefore = store.getState().config.visual.mirror;
    store.dispatch({ type: 'view.toggle-mirror' });
    assert.equal(store.getState().config.visual.mirror, !mirrorBefore);

    const revisionBefore = store.getState().config.revision;
    store.dispatch({ type: 'config.patch', patch: { visual: { lineWidthPx: 3 } } });
    assert.equal(store.getState().config.visual.lineWidthPx, 3);
    assert.ok(store.getState().config.revision > revisionBefore);

    store.dispatch({ type: 'config.patch', patch: { gesture: { atomScale: 1.5 } } });
    assert.equal(store.getState().config.gesture.atomScale, 1.5);

    store.dispatch({ type: 'view.cycle-dim' });
    assert.notEqual(store.getState().config.visual.dimMode, 'normal');

    assert.equal(camera.counts.started, 1);
    assert.equal(tracker.counts.init, 1);

    store.dispose();
});

test('camera.stop mengembalikan kamera mati dan gestur camera-inactive', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker();
    const store = createAppStore({ camera, tracker, config: createConfig() });

    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();
    store.setSnapshot(makeValidSnapshot(nowFresh()));
    assert.equal(store.getState().gesture.phase, 'arming');

    const resetBefore = tracker.counts.reset;
    store.dispatch({ type: 'camera.stop' });

    const stopped = store.getState();
    assert.equal(camera.counts.stopped, 1);
    assert.equal(stopped.camera.status, 'off');
    assert.equal(stopped.gesture.phase, 'tracking');
    assert.deepEqual(stopped.gesture.reasons, ['camera-inactive']);
    assert.ok(tracker.counts.reset > resetBefore);

    store.dispose();
});

test('camera.cycle-source mereset gestur dan meminta snapshot baru', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker();
    const store = createAppStore({ camera, tracker, config: createConfig() });

    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();
    store.setSnapshot(makeValidSnapshot(nowFresh()));
    assert.equal(store.getState().gesture.phase, 'arming');

    store.dispatch({ type: 'camera.cycle-source' });
    await flushAsyncWork();

    const cycled = store.getState();
    assert.equal(camera.counts.cycled, 1);
    assert.equal(cycled.camera.status, 'ready');
    assert.ok(cycled.camera.generation > 1);
    assert.equal(cycled.gesture.phase, 'tracking');
    assert.equal(cycled.gesture.progress, 0);
    assert.deepEqual(cycled.gesture.reasons, ['missing-hand']);

    store.dispose();
});

test('galat init tracker model-wasm dipetakan ke CameraError tanpa menyalakan kamera', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker(async () => {
        throw new TrackerInitError('model-wasm');
    });
    const store = createAppStore({ camera, tracker, config: createConfig() });

    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();

    const state = store.getState();
    assert.equal(tracker.counts.init, 1);
    assert.equal(camera.counts.started, 0);
    assert.equal(state.camera.status, 'error');
    assert.equal(state.camera.error?.code, 'model-wasm');
    assert.equal(state.camera.error?.message, 'aset model tangan gagal dimuat');
    assert.equal(state.camera.error?.recoverable, true);
    assert.equal(state.gesture.phase, 'tracking');

    store.dispose();
});

test('galat init tracker tanpa kode dipetakan ke unknown', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker(async () => {
        throw new Error('gagal generik');
    });
    const store = createAppStore({ camera, tracker, config: createConfig() });

    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();

    const state = store.getState();
    assert.equal(state.camera.error?.code, 'unknown');
    assert.equal(state.camera.error?.message, 'inisialisasi pelacakan gagal');
    assert.equal(state.camera.error?.detail, 'gagal generik');

    store.dispose();
});

test('snapshot segar yang sama tidak membangun ulang state, snapshot basi tetap diproses', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker();
    const store = createAppStore({ camera, tracker, config: createConfig() });
    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();

    let emissions = 0;
    const unsubscribe = store.subscribe(() => {
        emissions += 1;
    });

    const fresh = makeValidSnapshot(nowFresh() + 10_000);
    store.setSnapshot(fresh);
    const afterFresh = emissions;
    store.setSnapshot(fresh);
    assert.equal(emissions, afterFresh);

    const stale = makeValidSnapshot(nowFresh() - 500);
    store.setSnapshot(stale);
    const afterStale = emissions;
    store.setSnapshot(stale);
    assert.equal(emissions, afterStale + 1);

    unsubscribe();
    store.dispose();
});

test('dispose melepas tracker dan kamera lalu mengabaikan perintah berikutnya', async () => {
    const camera = createFakeCamera();
    const tracker = createFakeTracker();
    const store = createAppStore({ camera, tracker, config: createConfig() });

    store.dispatch({ type: 'camera.start' });
    await flushAsyncWork();
    store.dispatch({ type: 'ui.toggle-hud' });
    const hudBeforeDispose = store.getState().ui.hudHidden;

    store.dispose();
    assert.equal(tracker.counts.disposed, 1);
    assert.equal(camera.counts.disposed, 1);

    store.dispatch({ type: 'ui.toggle-hud' });
    assert.equal(store.getState().ui.hudHidden, hudBeforeDispose);

    store.dispose();
    assert.equal(tracker.counts.disposed, 1);
    assert.equal(camera.counts.disposed, 1);
});
