
import {
    CONTRACT_VERSION,
    FINGERTIP_LANDMARK_INDICES,
    PATH_IDS,
    computeCoverCrop,
    projectNormalizedPoint,
    type GestureConfig,
    type HandLabel,
    type HandObservation,
    type HandSnapshot,
    type ProjectedLandmark,
    type SessionViewport,
    type Vec2,
    type WorldLandmark,
} from '../../src/core/contracts.ts';
import { computePalmCenter } from '../../src/core/geometry.ts';

export const VIEWPORT: SessionViewport = {
    width: 1000,
    height: 600,
    dpr: 1,
    mirror: false,
    video: { width: 1000, height: 600 },
    crop: computeCoverCrop({ width: 1000, height: 600 }, { width: 1000, height: 600 }),
};

const HAND_SCALE = 3;

const SCREEN_OFFSETS: readonly Vec2[] = [
    { x: 0, y: 40 },
    { x: -10, y: 30 },
    { x: -15, y: 20 },
    { x: -18, y: 12 },
    { x: -20, y: 2 },
    { x: -30, y: -10 },
    { x: -28, y: -20 },
    { x: -26, y: -30 },
    { x: -24, y: -40 },
    { x: 0, y: -10 },
    { x: -2, y: -22 },
    { x: -4, y: -34 },
    { x: -6, y: -46 },
    { x: 20, y: -10 },
    { x: 18, y: -22 },
    { x: 16, y: -34 },
    { x: 14, y: -46 },
    { x: 10, y: -10 },
    { x: 8, y: -20 },
    { x: 6, y: -30 },
    { x: 0, y: -38 },
];

export function makeProjectedLandmarks(center: Vec2): readonly ProjectedLandmark[] {
    return SCREEN_OFFSETS.map((offset, index) => {
        const x = center.x + offset.x * HAND_SCALE;
        const y = center.y + offset.y * HAND_SCALE;
        return {
            index,
            nx: x / VIEWPORT.width,
            ny: y / VIEWPORT.height,
            nz: 0,
            x,
            y,
        };
    });
}

export function makeWorldLandmarks(label: HandLabel): readonly WorldLandmark[] {
    const zSign = label === 'right' ? 1 : -1;
    const points: WorldLandmark[] = [];
    for (let index = 0; index < 21; index += 1) {
        points.push({
            index,
            x: 0,
            y: 0.9 - index * 0.01,
            z: zSign * 0.1,
        });
    }
    points[0] = { index: 0, x: 0, y: -0.8, z: 0 };
    points[5] = { index: 5, x: 0, y: 0.9, z: zSign * 0.25 };
    points[9] = { index: 9, x: 0, y: 0.95, z: zSign * 0.25 };
    points[17] = { index: 17, x: 0, y: 0.9, z: zSign * 0.75 };
    return points;
}

export interface HandOptions {
    readonly isFresh?: boolean;
    readonly status?: HandObservation['status'];
    readonly center?: Vec2;
    readonly nowMs?: number;
}

export function makeHand(
    label: HandLabel,
    options: HandOptions = {},
): HandObservation {
    const center = options.center ?? (label === 'left' ? { x: 350, y: 300 } : { x: 650, y: 300 });
    const landmarks = makeProjectedLandmarks(center);
    const worldLandmarks = makeWorldLandmarks(label);
    const nowMs = options.nowMs ?? 0;

    const fingertips = PATH_IDS.map((pathId, index) => {
        const landmarkIndex = FINGERTIP_LANDMARK_INDICES[index];
        const point = landmarks[landmarkIndex];
        return {
            pathId,
            landmarkIndex,
            normalized: { x: point.nx, y: point.ny },
            screen: projectNormalizedPoint(point.nx, point.ny, VIEWPORT),
            visible: true,
        };
    });

    return {
        label,
        handednessScore: 0.95,
        status: options.status ?? 'present',
        isFresh: options.isFresh ?? true,
        visibleSinceMs: nowMs,
        lastSeenAtMs: nowMs,
        landmarks,
        worldLandmarks,
        fingertips,
        palmCenter: computePalmCenter(landmarks),
        palmCenterWorld: { x: 0, y: 0.57, z: 0.35 },
        palmNormalWorld: label === 'right' ? { x: 1, y: 0, z: 0 } : { x: -1, y: 0, z: 0 },
        palmFacingCamera: true,
        palmFacingRad: label === 'right' ? 0 : Math.PI,
        verticalAxisRad: 0,
    };
}

export function makeSnapshot(
    left: HandObservation | null,
    right: HandObservation | null,
    timestampMs = 0,
): HandSnapshot {
    return {
        contractVersion: CONTRACT_VERSION,
        sessionId: 1,
        frameId: 1,
        videoFrameId: 1,
        timestampMs,
        inferenceMs: 4,
        viewport: VIEWPORT,
        left,
        right,
    };
}

export function makeValidSnapshot(timestampMs = 0): HandSnapshot {
    return makeSnapshot(
        makeHand('left', { center: { x: 250, y: 300 }, nowMs: timestampMs }),
        makeHand('right', { center: { x: 750, y: 300 }, nowMs: timestampMs }),
        timestampMs,
    );
}

export function makeGestureConfig(overrides: Partial<GestureConfig> = {}): GestureConfig {
    return { verticalToleranceDeg: 25, atomScale: 1, ...overrides };
}
