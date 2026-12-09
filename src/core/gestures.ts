
import {
    TIMING,
    clamp,
    type GestureConfig,
    type GestureState,
    type HandSnapshot,
    type SessionViewport,
} from './contracts.ts';
import { createEmptyGestureMetrics, evaluateGesture } from './geometry.ts';

export interface GestureMachine {
    update(
        snapshot: HandSnapshot | null,
        viewport: SessionViewport,
        config: GestureConfig,
        nowMs: number,
    ): GestureState;
    reset(): void;
    getState(): GestureState;
}

const ZERO_VIEWPORT: SessionViewport = {
    width: 0,
    height: 0,
    dpr: 1,
    mirror: true,
    video: { width: 0, height: 0 },
    crop: { scale: 1, offsetX: 0, offsetY: 0 },
};

const DEFAULT_CONFIG: GestureConfig = { verticalToleranceDeg: 25, atomScale: 1 };

function inactiveState(
    viewport: SessionViewport,
    config: GestureConfig,
    nowMs: number,
): GestureState {
    return {
        phase: 'tracking',
        progress: 0,
        valid: false,
        reasons: ['camera-inactive'],
        armedHeldMs: 0,
        invalidHeldMs: 0,
        metrics: createEmptyGestureMetrics(viewport, config.verticalToleranceDeg),
        updatedAtMs: nowMs,
    };
}

export function createGestureMachine(): GestureMachine {
    let phase: GestureState['phase'] = 'tracking';
    let progress = 0;
    let armedSinceMs: number | null = null;
    let invalidSinceMs: number | null = null;
    let lastUpdateMs: number | null = null;
    let lastViewport: SessionViewport = ZERO_VIEWPORT;
    let lastConfig: GestureConfig = DEFAULT_CONFIG;
    let state: GestureState = inactiveState(ZERO_VIEWPORT, DEFAULT_CONFIG, 0);

    const reset = (): void => {
        phase = 'tracking';
        progress = 0;
        armedSinceMs = null;
        invalidSinceMs = null;
        lastUpdateMs = null;
        state = inactiveState(lastViewport, lastConfig, lastUpdateMs ?? 0);
    };

    const update = (
        snapshot: HandSnapshot | null,
        viewport: SessionViewport,
        config: GestureConfig,
        nowMs: number,
    ): GestureState => {
        lastViewport = viewport;
        lastConfig = config;

        if (snapshot === null) {
            phase = 'tracking';
            progress = 0;
            armedSinceMs = null;
            invalidSinceMs = null;
            lastUpdateMs = nowMs;
            state = inactiveState(viewport, config, nowMs);
            return state;
        }

        const dt = lastUpdateMs === null ? 0 : Math.max(0, nowMs - lastUpdateMs);
        lastUpdateMs = nowMs;

        const evaluation = evaluateGesture({
            snapshot,
            viewport,
            verticalToleranceDeg: config.verticalToleranceDeg,
            nowMs,
        });
        const wasValid = evaluation.valid;
        const rate = TIMING.morphRatePerMs;

        let armedHeld = 0;
        let invalidHeld = 0;

        if (phase === 'morph_out') {
            progress = clamp(progress - dt * rate, 0, 1);
            invalidHeld = invalidSinceMs === null ? 0 : Math.max(0, nowMs - invalidSinceMs);
            if (progress <= 0) {
                progress = 0;
                phase = 'tracking';
                armedSinceMs = null;
                invalidSinceMs = null;
                invalidHeld = 0;
            }
        } else if (wasValid) {
            invalidSinceMs = null;
            if (phase === 'tracking' || phase === 'arming') {
                if (armedSinceMs === null) {
                    armedSinceMs = nowMs;
                }
                const held = Math.max(0, nowMs - armedSinceMs);
                if (held >= TIMING.armStableMs) {
                    phase = 'morph_in';
                    armedHeld = TIMING.armStableMs;
                    progress = clamp(progress + dt * rate, 0, 1);
                } else {
                    phase = 'arming';
                    armedHeld = held;
                }
            } else if (phase === 'morph_in') {
                armedHeld = TIMING.armStableMs;
                progress = clamp(progress + dt * rate, 0, 1);
                if (progress >= 1) {
                    progress = 1;
                    phase = 'atom';
                }
            } else {
                armedHeld = TIMING.armStableMs;
                progress = 1;
            }
        } else {
            if (phase === 'tracking' || phase === 'arming') {
                phase = 'tracking';
                progress = 0;
                armedSinceMs = null;
                invalidSinceMs = null;
            } else {
                if (invalidSinceMs === null) {
                    invalidSinceMs = nowMs;
                }
                invalidHeld = Math.max(0, nowMs - invalidSinceMs);
                if (invalidHeld > TIMING.cancelGraceMs) {
                    phase = 'morph_out';
                }
            }
        }

        state = {
            phase,
            progress: clamp(progress, 0, 1),
            valid: wasValid,
            reasons: evaluation.reasons,
            armedHeldMs: armedHeld,
            invalidHeldMs: invalidHeld,
            metrics: evaluation,
            updatedAtMs: nowMs,
        };
        return state;
    };

    return {
        update,
        reset,
        getState: () => state,
    };
}
