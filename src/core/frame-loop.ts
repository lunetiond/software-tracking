
import {
    type FpsTarget,
    type FrameClock,
    type FrameListener,
    type FrameLoop,
    type FrameLoopDeps,
    type RenderFrame,
    type Unsubscribe,
} from './contracts.ts';

type RafCallback = (timestampMs: number) => void;
type RafHandle = number;

const FALLBACK_INTERVAL_MS = 1000 / 60;
const TIMING_TOLERANCE_MS = 1;

function nowMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

function readRequestAnimationFrame(): ((callback: RafCallback) => RafHandle) | null {
    const scope = globalThis as {
        requestAnimationFrame?: (callback: RafCallback) => RafHandle;
    };
    if (typeof scope.requestAnimationFrame !== 'function') {
        return null;
    }
    return (callback: RafCallback): RafHandle => scope.requestAnimationFrame?.(callback) ?? 0;
}

function readCancelAnimationFrame(): ((handle: RafHandle) => void) | null {
    const scope = globalThis as {
        cancelAnimationFrame?: (handle: RafHandle) => void;
    };
    if (typeof scope.cancelAnimationFrame !== 'function') {
        return null;
    }
    return (handle: RafHandle): void => {
        scope.cancelAnimationFrame?.(handle);
    };
}

export function createFrameLoop(deps: FrameLoopDeps): FrameLoop {
    let running = false;
    let sessionId = 0;
    let frameId = 0;
    let targetFps: FpsTarget = deps.targetFps === 30 ? 30 : 60;

    let sessionStartMs = 0;
    let lastEmitMs: number | null = null;

    let rafHandle: RafHandle | null = null;
    let timerHandle: number | null = null;
    let requestFrame: ((callback: RafCallback) => RafHandle) | null = null;
    let cancelFrame: ((handle: RafHandle) => void) | null = null;

    const listeners = new Set<FrameListener>();

    const emit = (frame: RenderFrame): void => {
        for (const listener of [...listeners]) {
            try {
                listener(frame);
            } catch {
            }
        }
    };

    const cancelScheduled = (): void => {
        if (rafHandle !== null) {
            if (cancelFrame !== null) {
                cancelFrame(rafHandle);
            }
            rafHandle = null;
        }
        if (timerHandle !== null) {
            clearTimeout(timerHandle);
            timerHandle = null;
        }
    };

    const schedule = (): void => {
        if (!running) {
            return;
        }
        if (requestFrame !== null) {
            rafHandle = requestFrame(tick);
            return;
        }
        timerHandle = setTimeout(() => {
            tick(nowMs());
        }, FALLBACK_INTERVAL_MS) as unknown as number;
    };

    const tick = (timestampMs: number): void => {
        rafHandle = null;
        timerHandle = null;
        if (!running) {
            return;
        }

        const at = Number.isFinite(timestampMs) ? timestampMs : nowMs();
        const interval = 1000 / targetFps;
        if (lastEmitMs !== null) {
            const sinceLastMs = at - lastEmitMs;
            if (sinceLastMs < interval - TIMING_TOLERANCE_MS) {
                schedule();
                return;
            }
        }

        const deltaMs = lastEmitMs === null ? 0 : Math.max(0, at - lastEmitMs);
        const elapsedMs = Math.max(0, at - sessionStartMs);
        lastEmitMs = at;

        const clock: FrameClock = {
            sessionId,
            frameId: frameId + 1,
            timeMs: at,
            deltaMs,
            elapsedMs,
            targetFps,
        };

        let frame: RenderFrame | null = null;
        try {
            frame = deps.computeFrame(clock);
        } catch {
            frame = null;
        }

        if (frame !== null) {
            frameId = clock.frameId;
            emit(frame);
        }

        schedule();
    };

    const start = (): void => {
        if (running) {
            return;
        }
        running = true;
        sessionId += 1;
        frameId = 0;
        sessionStartMs = nowMs();
        lastEmitMs = null;
        requestFrame = readRequestAnimationFrame();
        cancelFrame = readCancelAnimationFrame();
        schedule();
    };

    const stop = (): void => {
        if (!running) {
            return;
        }
        running = false;
        cancelScheduled();
        requestFrame = null;
        cancelFrame = null;
    };

    const setTargetFps = (fps: FpsTarget): void => {
        targetFps = fps === 30 ? 30 : 60;
    };

    const subscribe = (listener: FrameListener): Unsubscribe => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    };

    return {
        start,
        stop,
        isRunning: () => running,
        setTargetFps,
        subscribe,
    };
}
