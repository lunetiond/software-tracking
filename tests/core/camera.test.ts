
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CameraState } from '../../src/core/contracts.ts';
import { createCameraService } from '../../src/core/camera.ts';

interface DeviceSpec {
    readonly deviceId: string;
    readonly label: string;
}

interface FakeTrackHandle {
    readonly deviceId: string;
    stopped: boolean;
    readonly endedListeners: Set<() => void>;
    stop(): void;
    getSettings(): { deviceId: string };
    addEventListener(type: string, listener: () => void): void;
}

interface FakeStreamHandle {
    readonly stream: MediaStream;
    readonly track: FakeTrackHandle;
}

interface FakeVideoHandle {
    readonly element: HTMLVideoElement;
    readonly listeners: Map<string, Set<() => void>>;
}

interface FakeCameraEnvironment {
    readonly streams: FakeStreamHandle[];
    readonly videos: FakeVideoHandle[];
    readonly gumCalls: MediaStreamConstraints[];
    readonly enumerate: { count: number };
}

function createFakeStream(deviceId: string): FakeStreamHandle {
    const endedListeners = new Set<() => void>();
    const track: FakeTrackHandle = {
        deviceId,
        stopped: false,
        endedListeners,
        stop() {
            track.stopped = true;
        },
        getSettings: () => ({ deviceId }),
        addEventListener(type, listener) {
            if (type === 'ended') {
                endedListeners.add(listener);
            }
        },
    };
    const stream = {
        getTracks: () => [track],
        getVideoTracks: () => [track],
    } as unknown as MediaStream;
    return { stream, track };
}

function createFakeVideo(): FakeVideoHandle {
    const listeners = new Map<string, Set<() => void>>();
    const element: Record<string, unknown> = {
        muted: false,
        playsInline: false,
        autoplay: false,
        readyState: 1,
        videoWidth: 1280,
        videoHeight: 720,
        srcObject: null,
        setAttribute: () => undefined,
        addEventListener: (type: string, listener: () => void) => {
            const set = listeners.get(type) ?? new Set<() => void>();
            set.add(listener);
            listeners.set(type, set);
        },
        removeEventListener: (type: string, listener: () => void) => {
            listeners.get(type)?.delete(listener);
        },
        play: async () => undefined,
    };
    return { element: element as unknown as HTMLVideoElement, listeners };
}

function readRequestedDeviceId(constraints: MediaStreamConstraints): string | null {
    const video = constraints.video;
    if (video === undefined || video === true || video === false) {
        return null;
    }
    const deviceId = (video as MediaTrackConstraints).deviceId;
    if (typeof deviceId !== 'object' || deviceId === null || !('exact' in deviceId)) {
        return null;
    }
    const exact = (deviceId as { exact?: unknown }).exact;
    return typeof exact === 'string' ? exact : null;
}

function installGlobals(values: { readonly navigator?: unknown; readonly document?: unknown }): () => void {
    const entries = Object.entries(values);
    const saved = entries.map(
        ([key]) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
    );
    for (const [key, value] of entries) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    return () => {
        for (const [key, descriptor] of saved) {
            if (descriptor === undefined) {
                Reflect.deleteProperty(globalThis, key);
            } else {
                Object.defineProperty(globalThis, key, descriptor);
            }
        }
    };
}

function installFakeCamera(deviceSpecs: readonly DeviceSpec[]): {
    readonly environment: FakeCameraEnvironment;
    restore(): void;
} {
    const streams: FakeStreamHandle[] = [];
    const videos: FakeVideoHandle[] = [];
    const gumCalls: MediaStreamConstraints[] = [];
    const enumerate = { count: 0 };

    const mediaDevices = {
        async enumerateDevices() {
            enumerate.count += 1;
            return deviceSpecs.map((device, index) => ({
                kind: 'videoinput',
                deviceId: device.deviceId,
                label: device.label,
                groupId: `group-${index}`,
            })) as unknown as MediaDeviceInfo[];
        },
        async getUserMedia(constraints: MediaStreamConstraints) {
            gumCalls.push(constraints);
            const requested = readRequestedDeviceId(constraints);
            const fallback = deviceSpecs[0]?.deviceId ?? 'cam-1';
            const handle = createFakeStream(requested ?? fallback);
            streams.push(handle);
            return handle.stream;
        },
    } as unknown as MediaDevices;

    const documentFake = {
        createElement: (_tag: string) => {
            const video = createFakeVideo();
            videos.push(video);
            return video.element;
        },
    } as unknown as Document;

    const restore = installGlobals({ navigator: { mediaDevices }, document: documentFake });
    return { environment: { streams, videos, gumCalls, enumerate }, restore };
}

test('start tanpa mediaDevices menghasilkan error tanpa menyalakan kamera', async (t) => {
    const restore = installGlobals({ navigator: {} });
    t.after(restore);

    const camera = createCameraService();
    const statuses: CameraState['status'][] = [];
    camera.subscribe((state) => {
        statuses.push(state.status);
    });

    await camera.start();

    const state = camera.getState();
    assert.equal(state.status, 'error');
    assert.equal(state.error?.code, 'unknown');
    assert.equal(state.error?.detail, 'mediaDevices tidak tersedia');
    assert.equal(statuses[0], 'starting');
    assert.equal(statuses[statuses.length - 1], 'error');
    assert.equal(camera.getVideoElement(), null);

    camera.dispose();
});

test('start menyiapkan stream dan menjadi ready dengan ukuran video nyata', async (t) => {
    const { environment, restore } = installFakeCamera([
        { deviceId: 'cam-1', label: 'kamera uji' },
    ]);
    t.after(restore);

    const camera = createCameraService();
    const statuses: CameraState['status'][] = [];
    camera.subscribe((state) => {
        statuses.push(state.status);
    });

    await camera.start();

    const state = camera.getState();
    assert.equal(state.status, 'ready');
    assert.equal(state.generation, 1);
    assert.equal(state.activeDeviceId, 'cam-1');
    assert.deepEqual(state.devices, [{ deviceId: 'cam-1', label: 'kamera uji' }]);
    assert.deepEqual(state.video, { width: 1280, height: 720 });
    assert.equal(state.error, null);
    assert.equal(statuses[0], 'starting');
    assert.equal(statuses[statuses.length - 1], 'ready');

    assert.equal(environment.streams.length, 1);
    assert.equal(environment.videos.length, 1);
    assert.ok(environment.enumerate.count >= 2);
    assert.notEqual(camera.getVideoElement(), null);

    camera.dispose();
});

test('stop menghentikan track dan melepas srcObject', async (t) => {
    const { environment, restore } = installFakeCamera([
        { deviceId: 'cam-1', label: 'kamera uji' },
    ]);
    t.after(restore);

    const camera = createCameraService();
    await camera.start();

    const handle = environment.streams[0];
    assert.equal(handle.track.stopped, false);

    camera.stop();

    const state = camera.getState();
    assert.equal(handle.track.stopped, true);
    assert.equal(state.status, 'off');
    assert.equal(state.activeDeviceId, null);
    assert.equal(environment.videos[0].element.srcObject, null);

    camera.dispose();
});

test('track yang berakhir menjadi error kamera terlepas tanpa memulai ulang', async (t) => {
    const { environment, restore } = installFakeCamera([
        { deviceId: 'cam-1', label: 'kamera uji' },
    ]);
    t.after(restore);

    const camera = createCameraService();
    await camera.start();

    const handle = environment.streams[0];
    for (const listener of [...handle.track.endedListeners]) {
        listener();
    }

    const state = camera.getState();
    assert.equal(state.status, 'error');
    assert.equal(state.error?.code, 'not-found');
    assert.equal(state.error?.message, 'kamera terlepas');
    assert.equal(state.activeDeviceId, null);
    assert.equal(handle.track.stopped, true);
    assert.equal(environment.streams.length, 1);

    camera.dispose();
});

test('cycleSource memilih device berikutnya dan menghentikan stream lama', async (t) => {
    const { environment, restore } = installFakeCamera([
        { deviceId: 'cam-1', label: 'kamera satu' },
        { deviceId: 'cam-2', label: 'kamera dua' },
    ]);
    t.after(restore);

    const camera = createCameraService();
    await camera.start();
    assert.equal(camera.getState().activeDeviceId, 'cam-1');

    await camera.cycleSource();

    const state = camera.getState();
    assert.equal(environment.gumCalls.length, 2);
    assert.equal(readRequestedDeviceId(environment.gumCalls[1]), 'cam-2');
    assert.equal(state.status, 'ready');
    assert.equal(state.activeDeviceId, 'cam-2');
    assert.equal(state.video.width, 1280);
    assert.equal(environment.streams[0].track.stopped, true);
    assert.equal(environment.streams[1].track.stopped, false);

    camera.dispose();
});

test('cycleSource tanpa device kedua tidak mengubah stream aktif', async (t) => {
    const { environment, restore } = installFakeCamera([
        { deviceId: 'cam-1', label: 'kamera uji' },
    ]);
    t.after(restore);

    const camera = createCameraService();
    await camera.start();

    await camera.cycleSource();

    const state = camera.getState();
    assert.equal(environment.gumCalls.length, 1);
    assert.equal(state.status, 'ready');
    assert.equal(state.activeDeviceId, 'cam-1');
    assert.equal(environment.streams[0].track.stopped, false);

    camera.dispose();
});

test('dispose menghentikan track dan melepas elemen video', async (t) => {
    const { environment, restore } = installFakeCamera([
        { deviceId: 'cam-1', label: 'kamera uji' },
    ]);
    t.after(restore);

    const camera = createCameraService();
    await camera.start();

    camera.dispose();

    assert.equal(environment.streams[0].track.stopped, true);
    assert.equal(camera.getVideoElement(), null);

    const state = camera.getState();
    assert.equal(state.status, 'ready');
    assert.equal(state.activeDeviceId, 'cam-1');
});
