
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CONTRACT_VERSION,
    computeCoverCrop,
    type AtomRenderer,
    type CameraState,
    type FrameClock,
    type GestureState,
    type LinesRenderer,
    type RenderFrame,
    type SessionViewport,
    type VisualConfig,
} from '../../src/core/contracts.ts';
import { buildAtomFrame, INACTIVE_CLOSED_SHAPE } from '../../src/core/geometry.ts';
import { createCompositor } from '../../src/renderers/compositor.ts';

interface CallLog {
    readonly entries: string[];
    readonly frames: RenderFrame[];
}

interface RendererOptions {
    readonly throwOnDispose?: boolean;
}

function makeRenderer(name: string, log: CallLog, options: RendererOptions = {}): LinesRenderer {
    return {
        resize: (viewport: SessionViewport): void => {
            log.entries.push(`${name}:resize:${viewport.width}x${viewport.height}@${viewport.dpr}`);
        },
        render: (frame: RenderFrame): void => {
            log.frames.push(frame);
            log.entries.push(`${name}:render:${frame.clock.frameId}`);
        },
        clear: (): void => {
            log.entries.push(`${name}:clear`);
        },
        dispose: (): void => {
            log.entries.push(`${name}:dispose`);
            if (options.throwOnDispose === true) {
                throw new Error(`${name} dispose gagal`);
            }
        },
    };
}

function makeLog(): CallLog {
    return { entries: [], frames: [] };
}

const VIEWPORT: SessionViewport = {
    width: 1000,
    height: 600,
    dpr: 1,
    mirror: false,
    video: { width: 1000, height: 600 },
    crop: computeCoverCrop({ width: 1000, height: 600 }, { width: 1000, height: 600 }),
};

const CAMERA: CameraState = {
    status: 'off',
    generation: 1,
    activeDeviceId: null,
    devices: [],
    video: { width: 1000, height: 600 },
    error: null,
    updatedAtMs: 0,
};

const VISUAL: VisualConfig = {
    paletteId: 'cyber-neon',
    palette: ['#00e5ff', '#00ffa3', '#ffea00', '#ff5cf4', '#7c5cff'],
    lineWidthPx: 2,
    glowPercent: 60,
    showFingertipNodes: true,
    dimMode: 'normal',
    mirror: false,
    fpsTarget: 60,
    fxMode: 'standard',
};

function makeGesture(progress: number): GestureState {
    return {
        phase: progress > 0 ? 'atom' : 'tracking',
        progress,
        valid: progress > 0,
        reasons: progress > 0 ? ['none'] : ['camera-inactive'],
        armedHeldMs: 0,
        invalidHeldMs: 0,
        metrics: {
            palmCenter: { x: 500, y: 300 },
            palmDistancePx: 300,
            palmDistanceRatio: 0.3,
            minPalmDistancePx: 120,
            maxPalmDistancePx: 650,
            verticalDeviationRad: { left: 0, right: 0 },
            facingDeviationRad: { left: 0, right: 0 },
            verticalToleranceRad: Math.PI / 7.2,
            facingToleranceRad: Math.PI / 6,
            tiltRad: 0,
        },
        updatedAtMs: 0,
    };
}

function makeFrame(
    viewport: SessionViewport,
    progress = 0.5,
    clock: FrameClock = { sessionId: 1, frameId: 7, timeMs: 1200, deltaMs: 16, elapsedMs: 1200, targetFps: 60 },
): RenderFrame {
    const gesture = makeGesture(progress);
    return {
        contractVersion: CONTRACT_VERSION,
        clock,
        viewport,
        snapshot: null,
        camera: CAMERA,
        gesture,
        atom: buildAtomFrame({ gesture, viewport, clock, atomScale: 1 }),
        interaction: {
            singleHand: { active: false, hand: null, visibleCount: 0, pairs: [] },
            resonance: {
                active: false,
                strength: 0,
                averageGapPx: Number.POSITIVE_INFINITY,
                pathIndices: [],
            },
            shape: INACTIVE_CLOSED_SHAPE,
        },
        mode: progress > 0 ? 'atom' : 'tracking',
        visual: VISUAL,
    };
}

function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze((value as unknown as Record<string, unknown>)[key]);
        }
    }
    return value;
}

test('resize eksplisit diteruskan ke garis lalu atom, render pertama tidak resize ulang', () => {
    const log = makeLog();
    const lines = makeRenderer('lines', log);
    const atom: AtomRenderer = makeRenderer('atom', log);
    const compositor = createCompositor({ lines, atom });

    compositor.resize(VIEWPORT);
    assert.deepEqual(log.entries, ['lines:resize:1000x600@1', 'atom:resize:1000x600@1']);

    compositor.render(makeFrame(VIEWPORT));
    assert.deepEqual(log.entries.slice(2), ['lines:render:7', 'atom:render:7']);

    compositor.dispose();
});

test('render pertama tanpa resize memicu resize sekali lalu menggambar garis sebelum atom', () => {
    const log = makeLog();
    const lines = makeRenderer('lines', log);
    const atom: AtomRenderer = makeRenderer('atom', log);
    const compositor = createCompositor({ lines, atom });

    const frame = makeFrame(VIEWPORT);
    compositor.render(frame);
    assert.deepEqual(log.entries, [
        'lines:resize:1000x600@1',
        'atom:resize:1000x600@1',
        'lines:render:7',
        'atom:render:7',
    ]);

    compositor.render(frame);
    assert.deepEqual(log.entries.slice(4), ['lines:render:7', 'atom:render:7']);

    compositor.dispose();
});

test('frame diteruskan dengan identitas yang sama tanpa mutasi', () => {
    const log = makeLog();
    const lines = makeRenderer('lines', log);
    const atom: AtomRenderer = makeRenderer('atom', log);
    const compositor = createCompositor({ lines, atom });

    const frame = deepFreeze(makeFrame(VIEWPORT));
    compositor.render(frame);
    compositor.render(frame);

    assert.equal(log.frames.length, 4);
    for (const received of log.frames) {
        assert.equal(received, frame);
    }

    compositor.dispose();
});

test('perubahan viewport pada frame berikutnya memicu resize ulang', () => {
    const log = makeLog();
    const lines = makeRenderer('lines', log);
    const atom: AtomRenderer = makeRenderer('atom', log);
    const compositor = createCompositor({ lines, atom });

    compositor.render(makeFrame(VIEWPORT));
    const changed: SessionViewport = {
        ...VIEWPORT,
        dpr: 2,
        mirror: true,
        width: 1280,
    };
    compositor.render(
        makeFrame(changed, 0.5, {
            sessionId: 1,
            frameId: 8,
            timeMs: 1216,
            deltaMs: 16,
            elapsedMs: 1216,
            targetFps: 60,
        }),
    );

    assert.deepEqual(log.entries.slice(4), [
        'lines:resize:1280x600@2',
        'atom:resize:1280x600@2',
        'lines:render:8',
        'atom:render:8',
    ]);

    compositor.dispose();
});

test('dispose melepas garis lalu atom dan panggilan setelah dispose diabaikan', () => {
    const log = makeLog();
    const lines = makeRenderer('lines', log);
    const atom: AtomRenderer = makeRenderer('atom', log);
    const compositor = createCompositor({ lines, atom });

    compositor.render(makeFrame(VIEWPORT));
    compositor.dispose();
    assert.deepEqual(log.entries.slice(-2), ['lines:dispose', 'atom:dispose']);

    const settled = log.entries.length;
    compositor.render(makeFrame(VIEWPORT));
    compositor.resize(VIEWPORT);
    compositor.dispose();
    assert.equal(log.entries.length, settled);
});

test('atom tetap di-dispose ketika dispose garis melempar galat', () => {
    const log = makeLog();
    const lines = makeRenderer('lines', log, { throwOnDispose: true });
    const atom: AtomRenderer = makeRenderer('atom', log);
    const compositor = createCompositor({ lines, atom });

    assert.throws(() => {
        compositor.dispose();
    }, /lines dispose gagal/);
    assert.equal(log.entries.includes('lines:dispose'), true);
    assert.equal(log.entries.includes('atom:dispose'), true);
});
