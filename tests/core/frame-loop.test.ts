
import test from 'node:test';
import assert from 'node:assert/strict';
import type { FrameClock, RenderFrame } from '../../src/core/contracts.ts';
import { createFrameLoop } from '../../src/core/frame-loop.ts';

interface FakeRaf {
    readonly canceled: number[];
    request(callback: (timestampMs: number) => void): number;
    cancel(handle: number): void;
    flush(atMs: number): void;
    pendingCount(): number;
}

function createFakeRaf(): FakeRaf {
    const queue = new Map<number, (timestampMs: number) => void>();
    const canceled: number[] = [];
    let nextId = 1;
    return {
        canceled,
        request(callback) {
            const handle = nextId;
            nextId += 1;
            queue.set(handle, callback);
            return handle;
        },
        cancel(handle) {
            canceled.push(handle);
            queue.delete(handle);
        },
        flush(atMs) {
            const callbacks = [...queue.values()];
            queue.clear();
            for (const callback of callbacks) {
                callback(atMs);
            }
        },
        pendingCount: () => queue.size,
    };
}

function installFakeRaf(fake: FakeRaf): () => void {
    const scope = globalThis as unknown as {
        requestAnimationFrame?: (callback: (timestampMs: number) => void) => number;
        cancelAnimationFrame?: (handle: number) => void;
    };
    const originalRequest = scope.requestAnimationFrame;
    const originalCancel = scope.cancelAnimationFrame;
    scope.requestAnimationFrame = fake.request;
    scope.cancelAnimationFrame = fake.cancel;
    return () => {
        scope.requestAnimationFrame = originalRequest;
        scope.cancelAnimationFrame = originalCancel;
    };
}

function frameFor(clock: FrameClock): RenderFrame {
    return { clock } as unknown as RenderFrame;
}

test('start menjadwalkan satu frame dan memancarkan clock pertama', (t) => {
    const fake = createFakeRaf();
    t.after(installFakeRaf(fake));

    const clocks: FrameClock[] = [];
    const frames: RenderFrame[] = [];
    const loop = createFrameLoop({
        computeFrame: (clock) => {
            clocks.push(clock);
            return frameFor(clock);
        },
    });
    loop.subscribe((frame) => {
        frames.push(frame);
    });

    loop.start();
    assert.equal(loop.isRunning(), true);
    assert.equal(fake.pendingCount(), 1);

    loop.start();
    assert.equal(fake.pendingCount(), 1);
    assert.equal(clocks.length, 0);

    fake.flush(1000);

    assert.equal(clocks.length, 1);
    assert.equal(frames.length, 1);
    assert.equal(clocks[0].sessionId, 1);
    assert.equal(clocks[0].frameId, 1);
    assert.equal(clocks[0].deltaMs, 0);
    assert.equal(clocks[0].targetFps, 60);
    assert.equal(clocks[0].timeMs, 1000);
    assert.equal(fake.pendingCount(), 1);

    loop.stop();
});

test('target 30 fps menahan tick yang belum berjarak 33 ms', (t) => {
    const fake = createFakeRaf();
    t.after(installFakeRaf(fake));

    const clocks: FrameClock[] = [];
    const loop = createFrameLoop({
        targetFps: 30,
        computeFrame: (clock) => {
            clocks.push(clock);
            return frameFor(clock);
        },
    });
    loop.start();

    fake.flush(0);
    assert.equal(clocks.length, 1);
    assert.equal(clocks[0].targetFps, 30);

    fake.flush(10);
    assert.equal(clocks.length, 1);

    fake.flush(20);
    assert.equal(clocks.length, 1);

    fake.flush(33);
    assert.equal(clocks.length, 2);
    assert.equal(clocks[1].frameId, 2);
    assert.equal(clocks[1].deltaMs, 33);

    loop.stop();
});

test('setTargetFps mengubah interval gerbang saat berjalan', (t) => {
    const fake = createFakeRaf();
    t.after(installFakeRaf(fake));

    const clocks: FrameClock[] = [];
    const loop = createFrameLoop({
        computeFrame: (clock) => {
            clocks.push(clock);
            return frameFor(clock);
        },
    });
    loop.start();

    fake.flush(0);
    assert.equal(clocks.length, 1);
    assert.equal(clocks[0].targetFps, 60);

    loop.setTargetFps(30);
    fake.flush(10);
    assert.equal(clocks.length, 1);

    fake.flush(20);
    assert.equal(clocks.length, 1);

    fake.flush(34);
    assert.equal(clocks.length, 2);
    assert.equal(clocks[1].targetFps, 30);
    assert.equal(clocks[1].deltaMs, 34);

    loop.stop();
});

test('frame null tidak menaikkan frameId dan tidak memancarkan frame', (t) => {
    const fake = createFakeRaf();
    t.after(installFakeRaf(fake));

    let emit = false;
    const clocks: FrameClock[] = [];
    const frames: RenderFrame[] = [];
    const loop = createFrameLoop({
        computeFrame: (clock) => {
            clocks.push(clock);
            return emit ? frameFor(clock) : null;
        },
    });
    loop.subscribe((frame) => {
        frames.push(frame);
    });
    loop.start();

    fake.flush(100);
    fake.flush(200);
    assert.equal(clocks.length, 2);
    assert.equal(frames.length, 0);
    assert.equal(clocks[0].frameId, 1);
    assert.equal(clocks[1].frameId, 1);

    emit = true;
    fake.flush(300);
    fake.flush(400);

    assert.equal(frames.length, 2);
    assert.equal(frames[0].clock.frameId, 1);
    assert.equal(frames[1].clock.frameId, 2);

    loop.stop();
});

test('computeFrame yang melempar galat dilewati tanpa mematikan loop', (t) => {
    const fake = createFakeRaf();
    t.after(installFakeRaf(fake));

    let calls = 0;
    const loop = createFrameLoop({
        computeFrame: (clock) => {
            calls += 1;
            if (calls === 1) {
                throw new Error('gagal menghitung frame');
            }
            return frameFor(clock);
        },
    });
    loop.start();

    fake.flush(0);
    assert.equal(loop.isRunning(), true);

    fake.flush(100);
    assert.equal(calls, 2);

    loop.stop();
});

test('listener yang melempar galat tidak menghentikan listener lain', (t) => {
    const fake = createFakeRaf();
    t.after(installFakeRaf(fake));

    const received: FrameClock[] = [];
    const loop = createFrameLoop({ computeFrame: frameFor });
    loop.subscribe(() => {
        throw new Error('listener rusak');
    });
    loop.subscribe((frame) => {
        received.push(frame.clock);
    });
    loop.start();

    fake.flush(0);
    assert.equal(received.length, 1);

    loop.stop();
});

test('stop membatalkan frame terjadwal dan start ulang menaikkan sessionId', (t) => {
    const fake = createFakeRaf();
    t.after(installFakeRaf(fake));

    const clocks: FrameClock[] = [];
    const loop = createFrameLoop({
        computeFrame: (clock) => {
            clocks.push(clock);
            return frameFor(clock);
        },
    });

    loop.start();
    fake.flush(0);
    assert.equal(clocks.length, 1);
    assert.equal(clocks[0].sessionId, 1);
    assert.equal(fake.pendingCount(), 1);

    loop.stop();
    assert.equal(loop.isRunning(), false);
    assert.equal(fake.pendingCount(), 0);
    assert.deepEqual(fake.canceled, [2]);

    fake.flush(50);
    assert.equal(clocks.length, 1);

    loop.start();
    fake.flush(500);
    assert.equal(clocks.length, 2);
    assert.equal(clocks[1].sessionId, 2);
    assert.equal(clocks[1].frameId, 1);
    assert.equal(clocks[1].deltaMs, 0);

    loop.stop();
});
