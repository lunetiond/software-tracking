
import {
    ATOM_SPEC,
    FINGER_GATE,
    FINGERTIP_LANDMARK_INDICES,
    GESTURE_LIMITS,
    INDEX_MCP_LANDMARK_INDEX,
    INTERACTION_LIMITS,
    MIDDLE_MCP_LANDMARK_INDEX,
    ONE_EURO,
    ORBIT_TRANSFORMS,
    PALM_CENTER_LANDMARK_INDICES,
    PATH_IDS,
    PINKY_MCP_LANDMARK_INDEX,
    TIMING,
    WRIST_LANDMARK_INDEX,
    clamp,
    degToRad,
    getHand,
    isSnapshotFresh,
    lerp,
    type AtomFrame,
    type ClosedShapeFrame,
    type ElectronState,
    type FrameClock,
    type GestureInvalidReason,
    type GestureMetrics,
    type GestureState,
    type HandLabel,
    type HandObservation,
    type HandSnapshot,
    type InteractionFrame,
    type OrbitTransformDeg,
    type PalmMetrics,
    type PathId,
    type ProjectedLandmark,
    type ProjectedOrbitSample,
    type ResonanceFrame,
    type SessionViewport,
    type SingleHandFrame,
    type SingleHandPair,
    type TipAnchor,
    type Vec2,
    type Vec3,
    type WorldLandmark,
} from './contracts.ts';

const DEGENERATE_EPSILON = 1e-9;

const REASON_ORDER = [
    'camera-inactive',
    'missing-hand',
    'stale',
    'landmarks-incomplete',
    'lines-incomplete',
    'degenerate',
    'orientation',
    'facing',
    'distance',
    'outside-viewport',
] as const satisfies readonly GestureInvalidReason[];


function sub3(from: Vec3, to: Vec3): Vec3 {
    return { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
}

function cross3(a: Vec3, b: Vec3): Vec3 {
    return {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x,
    };
}

function length3(v: Vec3): number {
    return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function dot3(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function normalize3(v: Vec3): Vec3 {
    const len = length3(v);
    if (len < DEGENERATE_EPSILON) {
        return { x: 0, y: 0, z: 0 };
    }
    return { x: v.x / len, y: v.y / len, z: v.z / len };
}


export function computePalmCenter(landmarks: readonly ProjectedLandmark[]): Vec2 {
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const index of PALM_CENTER_LANDMARK_INDICES) {
        const point = landmarks[index];
        if (point === undefined) {
            continue;
        }
        sx += point.x;
        sy += point.y;
        count += 1;
    }
    if (count === 0) {
        return { x: 0, y: 0 };
    }
    return { x: sx / count, y: sy / count };
}

export function computePalmCenterWorld(worldLandmarks: readonly WorldLandmark[]): Vec3 {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let count = 0;
    for (const index of PALM_CENTER_LANDMARK_INDICES) {
        const point = worldLandmarks[index];
        if (point === undefined) {
            continue;
        }
        sx += point.x;
        sy += point.y;
        sz += point.z;
        count += 1;
    }
    if (count === 0) {
        return { x: 0, y: 0, z: 0 };
    }
    return { x: sx / count, y: sy / count, z: sz / count };
}


export function computePalmNormalWorld(worldLandmarks: readonly WorldLandmark[]): Vec3 {
    const wrist = worldLandmarks[WRIST_LANDMARK_INDEX];
    const indexMcp = worldLandmarks[INDEX_MCP_LANDMARK_INDEX];
    const pinkyMcp = worldLandmarks[PINKY_MCP_LANDMARK_INDEX];
    if (wrist === undefined || indexMcp === undefined || pinkyMcp === undefined) {
        return { x: 0, y: 0, z: 0 };
    }
    return normalize3(
        cross3(
            sub3({ x: wrist.x, y: wrist.y, z: wrist.z }, { x: indexMcp.x, y: indexMcp.y, z: indexMcp.z }),
            sub3({ x: wrist.x, y: wrist.y, z: wrist.z }, { x: pinkyMcp.x, y: pinkyMcp.y, z: pinkyMcp.z }),
        ),
    );
}

export function computeVerticalAxisRad(worldLandmarks: readonly WorldLandmark[]): number {
    const wrist = worldLandmarks[WRIST_LANDMARK_INDEX];
    const middleMcp = worldLandmarks[MIDDLE_MCP_LANDMARK_INDEX];
    if (wrist === undefined || middleMcp === undefined) {
        return Math.PI;
    }
    const vx = middleMcp.x - wrist.x;
    const vy = middleMcp.y - wrist.y;
    if (Math.abs(vx) < DEGENERATE_EPSILON && Math.abs(vy) < DEGENERATE_EPSILON) {
        return Math.PI;
    }
    return Math.atan2(vx, vy);
}

export function computePalmFacingRad(normal: Vec3): number {
    if (length3(normal) < DEGENERATE_EPSILON) {
        return 0;
    }
    return Math.atan2(normal.z, normal.x);
}


export function computeEmaAlpha(dtMs: number, tauMs: number = TIMING.emaTauMs): number {
    if (!(dtMs > 0) || !(tauMs > 0)) {
        return 1;
    }
    return clamp(1 - Math.exp(-dtMs / tauMs), 0, 1);
}


export interface OneEuroConfig {
    readonly minCutoff: number;
    readonly beta: number;
    readonly dCutoff: number;
    readonly velocityLeadMs: number;
    readonly maxLeadFraction: number;
}

export interface OneEuroAxisState {
    value: number;
    derivative: number;
    initialized: boolean;
}

export interface OneEuroVec3State {
    readonly x: OneEuroAxisState;
    readonly y: OneEuroAxisState;
    readonly z: OneEuroAxisState;
}

export interface OneEuroVec3Result {
    readonly state: OneEuroVec3State;
    readonly value: Vec3;
}

const ONE_EURO_CONFIG: OneEuroConfig = ONE_EURO;

function createAxis(): OneEuroAxisState {
    return { value: 0, derivative: 0, initialized: false };
}

export function createOneEuroVec3State(): OneEuroVec3State {
    return { x: createAxis(), y: createAxis(), z: createAxis() };
}

function lowPassAlpha(cutoffHz: number, dtSec: number): number {
    const safeCutoff = Math.max(cutoffHz, 1e-3);
    const tau = 1 / (2 * Math.PI * safeCutoff);
    return 1 / (1 + tau / Math.max(dtSec, 1e-6));
}

function stepAxisInPlace(
    axis: OneEuroAxisState,
    value: number,
    dtSec: number,
    config: OneEuroConfig,
): number {
    if (!axis.initialized) {
        axis.value = value;
        axis.derivative = 0;
        axis.initialized = true;
        return value;
    }
    const previousValue = axis.value;
    const derivativeAlpha = lowPassAlpha(config.dCutoff, dtSec);
    const rawDerivative = (value - previousValue) / dtSec;
    const derivative = derivativeAlpha * rawDerivative + (1 - derivativeAlpha) * axis.derivative;
    const cutoff = config.minCutoff + config.beta * Math.abs(derivative);
    const alpha = lowPassAlpha(cutoff, dtSec);
    const nextValue = previousValue + (value - previousValue) * alpha;
    axis.value = nextValue;
    axis.derivative = derivative;
    const delta = nextValue - previousValue;
    const leadFraction = clamp(
        config.velocityLeadMs / Math.max(dtSec * 1000, 1),
        0,
        config.maxLeadFraction,
    );
    return nextValue + delta * leadFraction;
}

export function applyOneEuroVec3InPlace(
    state: OneEuroVec3State,
    input: Vec3,
    dtMs: number,
    output: { x: number; y: number; z: number },
    config: OneEuroConfig = ONE_EURO_CONFIG,
): void {
    if (!(dtMs > 0)) {
        state.x.value = input.x;
        state.x.derivative = 0;
        state.x.initialized = true;
        state.y.value = input.y;
        state.y.derivative = 0;
        state.y.initialized = true;
        state.z.value = input.z;
        state.z.derivative = 0;
        state.z.initialized = true;
        output.x = input.x;
        output.y = input.y;
        output.z = input.z;
        return;
    }
    const dtSec = dtMs / 1000;
    output.x = stepAxisInPlace(state.x, input.x, dtSec, config);
    output.y = stepAxisInPlace(state.y, input.y, dtSec, config);
    output.z = stepAxisInPlace(state.z, input.z, dtSec, config);
}

export function seedOneEuroVec3InPlace(
    state: OneEuroVec3State,
    input: Vec3,
    blend: number,
    output: { x: number; y: number; z: number },
): void {
    const weight = clamp(blend, 0, 1);
    const seedAxis = (axis: OneEuroAxisState, value: number): number => {
        const next = axis.initialized ? axis.value + (value - axis.value) * weight : value;
        axis.value = next;
        axis.derivative = 0;
        axis.initialized = true;
        return next;
    };
    output.x = seedAxis(state.x, input.x);
    output.y = seedAxis(state.y, input.y);
    output.z = seedAxis(state.z, input.z);
}

function cloneAxis(axis: OneEuroAxisState): OneEuroAxisState {
    return { value: axis.value, derivative: axis.derivative, initialized: axis.initialized };
}

export function applyOneEuroVec3(
    state: OneEuroVec3State,
    input: Vec3,
    dtMs: number,
    config: OneEuroConfig = ONE_EURO_CONFIG,
): OneEuroVec3Result {
    const nextState: OneEuroVec3State = {
        x: cloneAxis(state.x),
        y: cloneAxis(state.y),
        z: cloneAxis(state.z),
    };
    const value = { x: 0, y: 0, z: 0 };
    applyOneEuroVec3InPlace(nextState, input, dtMs, value, config);
    return { state: nextState, value };
}


export interface HandAnatomy {
    readonly palmLength: number;
    readonly palmWidth: number;
    readonly ratio: number;
    readonly valid: boolean;
}

export function computeHandAnatomy(worldLandmarks: readonly Vec3[]): HandAnatomy {
    const wrist = worldLandmarks[WRIST_LANDMARK_INDEX];
    const indexMcp = worldLandmarks[INDEX_MCP_LANDMARK_INDEX];
    const middleMcp = worldLandmarks[MIDDLE_MCP_LANDMARK_INDEX];
    const pinkyMcp = worldLandmarks[PINKY_MCP_LANDMARK_INDEX];
    if (wrist === undefined || indexMcp === undefined || middleMcp === undefined || pinkyMcp === undefined) {
        return { palmLength: 0, palmWidth: 0, ratio: 0, valid: false };
    }
    const palmLength = length3(sub3(wrist, middleMcp));
    const palmWidth = length3(sub3(indexMcp, pinkyMcp));
    if (!(palmLength > DEGENERATE_EPSILON) || !(palmWidth > DEGENERATE_EPSILON)) {
        return { palmLength, palmWidth, ratio: 0, valid: false };
    }
    const ratio = palmLength / palmWidth;
    const valid = ratio >= FINGER_GATE.anatomyMinRatio && ratio <= FINGER_GATE.anatomyMaxRatio;
    return { palmLength, palmWidth, ratio, valid };
}

export function resolvePalmFacingCamera(label: HandLabel, normal: Vec3): boolean {
    if (length3(normal) < DEGENERATE_EPSILON) {
        return false;
    }
    const anatomicalSign = label === 'right' ? 1 : -1;
    return normal.x * anatomicalSign > 0;
}

const FINGER_CHAINS: readonly (readonly [number, number, number, number])[] = [
    [1, 2, 3, 4],
    [5, 6, 7, 8],
    [9, 10, 11, 12],
    [13, 14, 15, 16],
    [17, 18, 19, 20],
];

function readPoint(source: readonly Vec3[], index: number): Vec3 | null {
    return source[index] ?? null;
}

export function countExtendedFingerCandidates(
    worldLandmarks: readonly Vec3[],
): number {
    const wrist = readPoint(worldLandmarks, WRIST_LANDMARK_INDEX);
    if (wrist === null) {
        return 0;
    }
    let count = 0;
    for (let chainIndex = 0; chainIndex < FINGER_CHAINS.length; chainIndex += 1) {
        const chain = FINGER_CHAINS[chainIndex];
        if (chain === undefined) {
            continue;
        }
        const mcp = readPoint(worldLandmarks, chain[0]);
        const pip = readPoint(worldLandmarks, chain[1]);
        const tip = readPoint(worldLandmarks, chain[3]);
        if (mcp === null || pip === null || tip === null) {
            continue;
        }
        const isThumb = chainIndex === 0;
        const extensionRatio = isThumb ? 0.95 : 1.05;
        const minBendCos = isThumb ? 0.05 : 0.35;
        const tipToWrist = length3(sub3(wrist, tip));
        const pipToWrist = length3(sub3(wrist, pip));
        const extended =
            pipToWrist > DEGENERATE_EPSILON &&
            tipToWrist > pipToWrist * extensionRatio;
        const bendCos = dot3(normalize3(sub3(mcp, pip)), normalize3(sub3(pip, tip)));
        if (extended && bendCos >= minBendCos) {
            count += 1;
        }
    }
    return count;
}

export function evaluateFingertipVisibility(
    worldLandmarks: readonly Vec3[],
    palmCenterWorld: Vec3,
    palmFacingCamera: boolean,
): readonly boolean[] {
    const result: boolean[] = [];
    const wrist = readPoint(worldLandmarks, WRIST_LANDMARK_INDEX);

    if (wrist === null) {
        for (let index = 0; index < FINGER_CHAINS.length; index += 1) {
            result.push(false);
        }
        return result;
    }

    const baseExtensionRatio = palmFacingCamera
        ? FINGER_GATE.minTipToWristRatio
        : FINGER_GATE.backOfHandExtensionRatio;

    for (let chainIndex = 0; chainIndex < FINGER_CHAINS.length; chainIndex += 1) {
        const chain = FINGER_CHAINS[chainIndex];
        if (chain === undefined) {
            result.push(false);
            continue;
        }
        const mcp = readPoint(worldLandmarks, chain[0]);
        const pip = readPoint(worldLandmarks, chain[1]);
        const tip = readPoint(worldLandmarks, chain[3]);
        if (mcp === null || pip === null || tip === null) {
            result.push(false);
            continue;
        }

        const isThumb = chainIndex === 0;
        const extensionRatio = isThumb
            ? baseExtensionRatio * 0.95
            : baseExtensionRatio;
        const minBendCos = isThumb ? 0.05 : FINGER_GATE.minExtendedBendCos;
        const tipToWrist = length3(sub3(wrist, tip));
        const pipToWrist = length3(sub3(wrist, pip));
        const extended =
            pipToWrist > DEGENERATE_EPSILON && tipToWrist > pipToWrist * extensionRatio;

        const bendCos = dot3(normalize3(sub3(mcp, pip)), normalize3(sub3(pip, tip)));
        const straight = bendCos >= minBendCos;

        const tipDistance = length3(sub3(palmCenterWorld, tip));
        const pipDistance = length3(sub3(palmCenterWorld, pip));
        const foldedIntoPalm =
            pipDistance > DEGENERATE_EPSILON &&
            tipDistance < pipDistance * FINGER_GATE.minTipToPalmRatio;

        const open = isThumb ? extended || straight : extended && straight;
        result.push(open && !foldedIntoPalm);
    }
    return result;
}


export function createEmptyGestureMetrics(
    viewport: SessionViewport,
    verticalToleranceDeg: number,
): GestureMetrics {
    const width = viewport.width > 0 ? viewport.width : 0;
    return {
        palmCenter: { x: 0, y: 0 },
        palmDistancePx: 0,
        palmDistanceRatio: 0,
        minPalmDistancePx: GESTURE_LIMITS.minPalmDistancePx,
        maxPalmDistancePx: GESTURE_LIMITS.maxPalmDistanceRatio * width,
        verticalDeviationRad: { left: Math.PI, right: Math.PI },
        facingDeviationRad: { left: Math.PI, right: Math.PI },
        verticalToleranceRad: degToRad(
            clamp(
                verticalToleranceDeg,
                GESTURE_LIMITS.verticalToleranceDegMin,
                GESTURE_LIMITS.verticalToleranceDegMax,
            ),
        ),
        facingToleranceRad: degToRad(GESTURE_LIMITS.facingToleranceDeg),
        tiltRad: 0,
    };
}

export interface GestureEvaluationInput {
    readonly snapshot: HandSnapshot | null;
    readonly viewport: SessionViewport;
    readonly verticalToleranceDeg: number;
    readonly nowMs: number;
}

export interface GestureEvaluation extends GestureMetrics {
    readonly valid: boolean;
    readonly reasons: readonly GestureInvalidReason[];
}

function orderedReasons(reasons: Set<GestureInvalidReason>): readonly GestureInvalidReason[] {
    if (reasons.size === 0) {
        return ['none'];
    }
    const ordered: GestureInvalidReason[] = [];
    for (const reason of REASON_ORDER) {
        if (reasons.has(reason)) {
            ordered.push(reason);
        }
    }
    return ordered;
}

function isInsideViewport(point: Vec2, viewport: SessionViewport): boolean {
    return point.x >= 0 && point.x <= viewport.width && point.y >= 0 && point.y <= viewport.height;
}


export function evaluateGesture(input: GestureEvaluationInput): GestureEvaluation {
    const { snapshot, viewport, nowMs } = input;
    const base = createEmptyGestureMetrics(viewport, input.verticalToleranceDeg);
    const reasons = new Set<GestureInvalidReason>();

    const left = getHand(snapshot, 'left');
    const right = getHand(snapshot, 'right');

    if (snapshot === null) {
        reasons.add('missing-hand');
        return { ...base, valid: false, reasons: orderedReasons(reasons) };
    }
    if (!isSnapshotFresh(snapshot, nowMs)) {
        reasons.add('stale');
    }

    const sides: readonly { label: HandLabel; hand: HandObservation | null }[] = [
        { label: 'left', hand: left },
        { label: 'right', hand: right },
    ];

    const verticalDev = { left: Math.PI, right: Math.PI };
    const facingDev = { left: Math.PI, right: Math.PI };
    let anyIncomplete = false;
    let anyLinesIncomplete = false;
    let anyDegenerate = false;
    let anyOutside = false;
    let bothReady = true;

    for (const { label, hand } of sides) {
        if (hand === null) {
            bothReady = false;
            continue;
        }
        if (!hand.isFresh) {
            reasons.add('stale');
        }
        if (!isInsideViewport(hand.palmCenter, viewport)) {
            anyOutside = true;
        }
        if (hand.landmarks.length < 21 || hand.worldLandmarks.length < 21) {
            anyIncomplete = true;
            bothReady = false;
            continue;
        }
        const wrist = hand.worldLandmarks[WRIST_LANDMARK_INDEX];
        const indexMcp = hand.worldLandmarks[INDEX_MCP_LANDMARK_INDEX];
        const middleMcp = hand.worldLandmarks[MIDDLE_MCP_LANDMARK_INDEX];
        const pinkyMcp = hand.worldLandmarks[PINKY_MCP_LANDMARK_INDEX];
        const verticalVec = sub3(
            { x: wrist.x, y: wrist.y, z: wrist.z },
            { x: middleMcp.x, y: middleMcp.y, z: middleMcp.z },
        );
        const normalVec = cross3(
            sub3({ x: wrist.x, y: wrist.y, z: wrist.z }, { x: indexMcp.x, y: indexMcp.y, z: indexMcp.z }),
            sub3({ x: wrist.x, y: wrist.y, z: wrist.z }, { x: pinkyMcp.x, y: pinkyMcp.y, z: pinkyMcp.z }),
        );
        if (length3(verticalVec) < DEGENERATE_EPSILON || length3(normalVec) < DEGENERATE_EPSILON) {
            anyDegenerate = true;
            bothReady = false;
            continue;
        }
        const anatomy = computeHandAnatomy(hand.worldLandmarks);
        if (!anatomy.valid) {
            anyDegenerate = true;
            bothReady = false;
        }
        if (hand.fingertips.length < PATH_IDS.length) {
            anyLinesIncomplete = true;
        } else {
            let visiblePaths = 0;
            for (const tip of hand.fingertips) {
                if (tip.visible) {
                    visiblePaths += 1;
                }
            }
            if (visiblePaths < GESTURE_LIMITS.atomMinVisiblePaths) {
                anyLinesIncomplete = true;
            }
        }
        verticalDev[label] = Math.abs(Math.atan2(verticalVec.x, verticalVec.y));
        facingDev[label] = hand.palmFacingCamera ? 0 : Math.PI;
    }

    let palmCenter: Vec2 = { x: 0, y: 0 };
    let palmDistancePx = 0;
    let palmDistanceRatio = 0;
    let tiltRad = 0;

    if (left !== null && right !== null) {
        palmCenter = {
            x: (left.palmCenter.x + right.palmCenter.x) / 2,
            y: (left.palmCenter.y + right.palmCenter.y) / 2,
        };
        palmDistancePx = Math.abs(left.palmCenter.x - right.palmCenter.x);
        palmDistanceRatio = viewport.width > 0 ? palmDistancePx / viewport.width : 0;
        tiltRad = Math.atan2(
            right.palmCenter.y - left.palmCenter.y,
            right.palmCenter.x - left.palmCenter.x,
        );
        if (
            palmDistancePx < base.minPalmDistancePx ||
            palmDistanceRatio <= GESTURE_LIMITS.atomMinPalmDistanceRatio
        ) {
            reasons.add('distance');
        }
    } else {
        bothReady = false;
        reasons.add('missing-hand');
    }

    if (anyIncomplete) {
        reasons.add('landmarks-incomplete');
    }
    if (anyLinesIncomplete) {
        reasons.add('lines-incomplete');
    }
    if (anyDegenerate) {
        reasons.add('degenerate');
    }
    if (anyOutside) {
        reasons.add('outside-viewport');
    }
    if (bothReady) {
        if (facingDev.left > base.facingToleranceRad || facingDev.right > base.facingToleranceRad) {
            reasons.add('facing');
        }
    }

    const metrics: GestureMetrics = {
        palmCenter,
        palmDistancePx,
        palmDistanceRatio,
        minPalmDistancePx: base.minPalmDistancePx,
        maxPalmDistancePx: base.maxPalmDistancePx,
        verticalDeviationRad: { left: verticalDev.left, right: verticalDev.right },
        facingDeviationRad: { left: facingDev.left, right: facingDev.right },
        verticalToleranceRad: base.verticalToleranceRad,
        facingToleranceRad: base.facingToleranceRad,
        tiltRad,
    };

    const valid = reasons.size === 0;
    return { ...metrics, valid, reasons: orderedReasons(reasons) };
}


function rotateEulerDeg(point: Vec3, xDeg: number, yDeg: number, zDeg: number): Vec3 {
    const rx = degToRad(xDeg);
    const ry = degToRad(yDeg);
    const rz = degToRad(zDeg);

    const y1 = point.y * Math.cos(rx) - point.z * Math.sin(rx);
    const z1 = point.y * Math.sin(rx) + point.z * Math.cos(rx);

    const x2 = point.x * Math.cos(ry) + z1 * Math.sin(ry);
    const z2 = -point.x * Math.sin(ry) + z1 * Math.cos(ry);

    const x3 = x2 * Math.cos(rz) - y1 * Math.sin(rz);
    const y3 = x2 * Math.sin(rz) + y1 * Math.cos(rz);

    return { x: x3, y: y3, z: z2 };
}

function ellipseLocal(theta: number, radiusPx: number, semiMinorPx: number): Vec3 {
    return { x: radiusPx * Math.cos(theta), y: semiMinorPx * Math.sin(theta), z: 0 };
}

function projectOrbitPoint(
    local: Vec3,
    orbit: OrbitTransformDeg,
    tiltRad: number,
    center: Vec2,
    radiusPx: number,
): Vec2 {
    const rotated = rotateEulerDeg(local, orbit.x, orbit.y, orbit.z);
    const depthNorm = rotated.z / Math.max(radiusPx, 1);
    const denom = Math.max(ATOM_SPEC.cameraZ - depthNorm, ATOM_SPEC.near);
    const factor = ATOM_SPEC.cameraZ / denom;
    const sx = rotated.x * factor;
    const sy = -rotated.y * factor;
    const cos = Math.cos(tiltRad);
    const sin = Math.sin(tiltRad);
    return {
        x: center.x + sx * cos - sy * sin,
        y: center.y + sx * sin + sy * cos,
    };
}

export interface AtomFrameInput {
    readonly gesture: GestureState;
    readonly viewport: SessionViewport;
    readonly clock: FrameClock;
    readonly atomScale: number;
}

export function buildAtomFrame(input: AtomFrameInput): AtomFrame {
    const { gesture, viewport, clock } = input;
    const atomScale = clamp(input.atomScale, 0.5, 2);
    const metrics = gesture.metrics;

    const distancePx = metrics.palmDistancePx;
    const minRadius = ATOM_SPEC.minRadiusPx;
    const maxRadius = ATOM_SPEC.maxRadiusViewportRatio * Math.min(viewport.width, viewport.height);
    const rawRadius = ATOM_SPEC.radiusRatio * distancePx * atomScale;
    const radiusPx = clamp(rawRadius, minRadius, Math.max(minRadius, maxRadius));
    const semiMinorPx = radiusPx * ATOM_SPEC.semiMinorRatio;
    const tiltRad = metrics.tiltRad;
    const center = metrics.palmCenter;

    const span = metrics.maxPalmDistancePx - metrics.minPalmDistancePx;
    const closeness = span > 0 ? clamp((distancePx - metrics.minPalmDistancePx) / span, 0, 1) : 1;
    const ratioSpan = Math.max(1 - GESTURE_LIMITS.atomMinPalmDistanceRatio, 1e-6);
    const spanRatio = clamp(
        (metrics.palmDistanceRatio - GESTURE_LIMITS.atomMinPalmDistanceRatio) / ratioSpan,
        0,
        1,
    );
    const orbitSpeedRadPerSec = lerp(
        ATOM_SPEC.electronSpeedFar,
        ATOM_SPEC.electronSpeedNear,
        spanRatio > 0 ? spanRatio : closeness * 0.35,
    );
    const nucleusGlow = clamp(0.32 + 0.68 * spanRatio, 0, 1);

    const palmMetrics: PalmMetrics = {
        center,
        distancePx,
        radiusPx,
        semiMinorPx,
        tiltRad,
        orbitSpeedRadPerSec,
        atomScale,
        spanRatio,
    };

    const progress = clamp(gesture.progress, 0, 1);
    if (progress <= 0) {
        return {
            phase: gesture.phase,
            active: false,
            progress: 0,
            scale: atomScale,
            metrics: palmMetrics,
            orbits: ORBIT_TRANSFORMS,
            samplesPerOrbit: 0,
            samples: [],
            electrons: [],
            nucleusCount: ATOM_SPEC.nucleusCount,
            nucleusGlow,
        };
    }

    const samplesPerOrbit = ATOM_SPEC.orbitSampleCount;
    const samples: ProjectedOrbitSample[] = [];
    ORBIT_TRANSFORMS.forEach((orbit, orbitIndex) => {
        for (let i = 0; i < samplesPerOrbit; i += 1) {
            const t = i / samplesPerOrbit;
            const point = projectOrbitPoint(
                ellipseLocal(t * Math.PI * 2, radiusPx, semiMinorPx),
                orbit,
                tiltRad,
                center,
                radiusPx,
            );
            samples.push({ pathId: orbit.pathId, orbitIndex, t, point });
        }
    });

    const seconds = clock.elapsedMs / 1000;
    const electrons: ElectronState[] = [];
    ORBIT_TRANSFORMS.forEach((orbit, orbitIndex) => {
        for (let e = 0; e < ATOM_SPEC.electronsPerOrbit; e += 1) {
            const angleRad = orbitSpeedRadPerSec * seconds + orbitIndex * (Math.PI / 3) + e * Math.PI;
            const point = projectOrbitPoint(
                ellipseLocal(angleRad, radiusPx, semiMinorPx),
                orbit,
                tiltRad,
                center,
                radiusPx,
            );
            electrons.push({ orbitIndex, angleRad, point });
        }
    });

    return {
        phase: gesture.phase,
        active: true,
        progress,
        scale: atomScale,
        metrics: palmMetrics,
        orbits: ORBIT_TRANSFORMS,
        samplesPerOrbit,
        samples,
        electrons,
        nucleusCount: ATOM_SPEC.nucleusCount,
        nucleusGlow,
    };
}

export const PATH_FINGERTIP_INDICES: readonly number[] = FINGERTIP_LANDMARK_INDICES;

export function pathIdAt(index: number): (typeof PATH_IDS)[number] | null {
    return PATH_IDS[index] ?? null;
}


export interface ShapeAnchor {
    readonly key: string;
    readonly pathId: PathId;
    readonly screen: Vec2;
}

function tipDistance(a: Vec2, b: Vec2): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
}

function visibleTipMap(hand: HandObservation): ReadonlyMap<PathId, Vec2> {
    const map = new Map<PathId, Vec2>();
    for (const tip of hand.fingertips) {
        if (tip.visible) {
            map.set(tip.pathId, tip.screen);
        }
    }
    return map;
}

export function selectSingleHandPairs(
    hand: HandObservation,
    previous: readonly SingleHandPair[] = [],
): readonly SingleHandPair[] {
    const visible = visibleTipMap(hand);
    const used = new Set<PathId>();
    const pairs: SingleHandPair[] = [];

    const pushPair = (aPath: PathId, bPath: PathId): void => {
        const a = visible.get(aPath);
        const b = visible.get(bPath);
        if (a === undefined || b === undefined) {
            return;
        }
        const distancePx = tipDistance(a, b);
        if (distancePx < INTERACTION_LIMITS.singleHandMinPairDistancePx) {
            return;
        }
        used.add(aPath);
        used.add(bPath);
        const aAnchor: TipAnchor = { pathId: aPath, screen: a };
        const bAnchor: TipAnchor = { pathId: bPath, screen: b };
        pairs.push({ a: aAnchor, b: bAnchor, distancePx });
    };

    const keepThreshold =
        INTERACTION_LIMITS.singleHandMinPairDistancePx - INTERACTION_LIMITS.singleHandPairHysteresisPx;
    for (const pair of previous) {
        if (used.has(pair.a.pathId) || used.has(pair.b.pathId)) {
            continue;
        }
        const a = visible.get(pair.a.pathId);
        const b = visible.get(pair.b.pathId);
        if (a === undefined || b === undefined) {
            continue;
        }
        const distancePx = tipDistance(a, b);
        if (distancePx < keepThreshold) {
            continue;
        }
        if (distancePx < INTERACTION_LIMITS.singleHandMinPairDistancePx) {
            used.add(pair.a.pathId);
            used.add(pair.b.pathId);
            pairs.push({
                a: { pathId: pair.a.pathId, screen: a },
                b: { pathId: pair.b.pathId, screen: b },
                distancePx,
            });
        } else {
            pushPair(pair.a.pathId, pair.b.pathId);
        }
    }

    for (; ;) {
        let bestA: PathId | null = null;
        let bestB: PathId | null = null;
        let bestDistance = -1;
        const remaining: Array<{ pathId: PathId; screen: Vec2 }> = [];
        for (const [pathId, screen] of visible) {
            if (!used.has(pathId)) {
                remaining.push({ pathId, screen });
            }
        }
        for (let i = 0; i < remaining.length; i += 1) {
            for (let j = i + 1; j < remaining.length; j += 1) {
                const a = remaining[i];
                const b = remaining[j];
                if (a === undefined || b === undefined) {
                    continue;
                }
                const distancePx = tipDistance(a.screen, b.screen);
                if (distancePx > bestDistance) {
                    bestDistance = distancePx;
                    bestA = a.pathId;
                    bestB = b.pathId;
                }
            }
        }
        if (
            bestA === null ||
            bestB === null ||
            bestDistance < INTERACTION_LIMITS.singleHandMinPairDistancePx
        ) {
            break;
        }
        pushPair(bestA, bestB);
    }

    return pairs;
}

export function buildSingleHandFrame(
    hand: HandObservation | null,
    previousPairs: readonly SingleHandPair[] = [],
): SingleHandFrame {
    if (hand === null || hand.status === 'lost' || !hand.isFresh) {
        return { active: false, hand: null, visibleCount: 0, pairs: [] };
    }
    let visibleCount = 0;
    for (const tip of hand.fingertips) {
        if (tip.visible) {
            visibleCount += 1;
        }
    }
    if (visibleCount < INTERACTION_LIMITS.singleHandMinVisibleTips) {
        return { active: false, hand: hand.label, visibleCount, pairs: [] };
    }
    return {
        active: true,
        hand: hand.label,
        visibleCount,
        pairs: selectSingleHandPairs(hand, previousPairs),
    };
}

export function buildVerticalResonance(
    left: HandObservation | null,
    right: HandObservation | null,
): ResonanceFrame {
    if (left === null || right === null) {
        return { active: false, strength: 0, averageGapPx: Number.POSITIVE_INFINITY, pathIndices: [] };
    }
    const leftTips = visibleTipMap(left);
    const rightTips = visibleTipMap(right);
    const indices: number[] = [];
    let total = 0;
    for (let index = 0; index < PATH_IDS.length; index += 1) {
        const pathId = PATH_IDS[index];
        const a = leftTips.get(pathId);
        const b = rightTips.get(pathId);
        if (a === undefined || b === undefined) {
            continue;
        }
        const gap = Math.abs(a.y - b.y);
        if (gap <= INTERACTION_LIMITS.resonanceMaxGapPx) {
            indices.push(index);
            total += gap;
        }
    }
    if (indices.length === 0) {
        return { active: false, strength: 0, averageGapPx: Number.POSITIVE_INFINITY, pathIndices: [] };
    }
    const averageGapPx = total / indices.length;
    const strength = clamp(
        1 - averageGapPx / INTERACTION_LIMITS.resonanceMaxGapPx,
        0,
        1,
    );
    return { active: true, strength, averageGapPx, pathIndices: indices };
}

export function collectShapeAnchors(hands: readonly HandObservation[]): readonly ShapeAnchor[] {
    const anchors: ShapeAnchor[] = [];
    for (const hand of hands) {
        for (const tip of hand.fingertips) {
            if (tip.visible) {
                anchors.push({
                    key: `${hand.label}:${tip.pathId}`,
                    pathId: tip.pathId,
                    screen: tip.screen,
                });
            }
        }
    }
    return anchors;
}

export function polygonArea(points: readonly Vec2[]): number {
    if (points.length < 3) {
        return 0;
    }
    let sum = 0;
    for (let index = 0; index < points.length; index += 1) {
        const current = points[index];
        const next = points[(index + 1) % points.length];
        if (current === undefined || next === undefined) {
            continue;
        }
        sum += current.x * next.y - next.x * current.y;
    }
    return Math.abs(sum) / 2;
}

export function polygonMaxGap(points: readonly Vec2[]): number {
    if (points.length < 2) {
        return Number.POSITIVE_INFINITY;
    }
    let maxGap = 0;
    for (let index = 0; index < points.length; index += 1) {
        const current = points[index];
        const next = points[(index + 1) % points.length];
        if (current === undefined || next === undefined) {
            continue;
        }
        maxGap = Math.max(maxGap, tipDistance(current, next));
    }
    return maxGap;
}

export function sortShapeAnchors(anchors: readonly ShapeAnchor[]): readonly ShapeAnchor[] {
    if (anchors.length === 0) {
        return [];
    }
    let sx = 0;
    let sy = 0;
    for (const anchor of anchors) {
        sx += anchor.screen.x;
        sy += anchor.screen.y;
    }
    const cx = sx / anchors.length;
    const cy = sy / anchors.length;
    return [...anchors].sort((a, b) => {
        const angleA = Math.atan2(a.screen.y - cy, a.screen.x - cx);
        const angleB = Math.atan2(b.screen.y - cy, b.screen.x - cx);
        if (angleA !== angleB) {
            return angleA - angleB;
        }
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
}

export function buildClosedShape(anchors: readonly ShapeAnchor[]): ClosedShapeFrame | null {
    if (anchors.length < 3) {
        return null;
    }
    const sorted = sortShapeAnchors(anchors);
    const points = sorted.map((anchor) => anchor.screen);
    const areaPx2 = polygonArea(points);

    let sx = 0;
    let sy = 0;
    for (const point of points) {
        sx += point.x;
        sy += point.y;
    }
    const centroid: Vec2 = { x: sx / points.length, y: sy / points.length };

    let covXX = 0;
    let covYY = 0;
    let covXY = 0;
    for (const point of points) {
        const dx = point.x - centroid.x;
        const dy = point.y - centroid.y;
        covXX += dx * dx;
        covYY += dy * dy;
        covXY += dx * dy;
    }
    const tiltRad = 0.5 * Math.atan2(2 * covXY, covXX - covYY);

    return {
        active: true,
        pathIds: sorted.map((anchor) => anchor.pathId),
        points,
        areaPx2,
        centroid,
        tiltRad,
    };
}


export const INACTIVE_CLOSED_SHAPE: ClosedShapeFrame = {
    active: false,
    pathIds: [],
    points: [],
    areaPx2: 0,
    centroid: { x: 0, y: 0 },
    tiltRad: 0,
};

export const INACTIVE_INTERACTION_FRAME: InteractionFrame = {
    singleHand: { active: false, hand: null, visibleCount: 0, pairs: [] },
    resonance: { active: false, strength: 0, averageGapPx: Number.POSITIVE_INFINITY, pathIndices: [] },
    shape: INACTIVE_CLOSED_SHAPE,
};

export interface InteractionState {
    readonly pairs: readonly SingleHandPair[];
    readonly shape: ClosedShapeFrame | null;
}

export function createInteractionState(): InteractionState {
    return { pairs: [], shape: null };
}

export interface InteractionFrameInput {
    readonly snapshot: HandSnapshot | null;
    readonly state: InteractionState;
}

export interface InteractionFrameResult {
    readonly frame: InteractionFrame;
    readonly state: InteractionState;
}

function isLiveHand(hand: HandObservation | null): hand is HandObservation {
    return hand !== null && hand.status !== 'lost' && hand.isFresh;
}

export function buildInteractionFrame(input: InteractionFrameInput): InteractionFrameResult {
    const left = getHand(input.snapshot, 'left');
    const right = getHand(input.snapshot, 'right');
    const liveHands: HandObservation[] = [];
    if (isLiveHand(left)) {
        liveHands.push(left);
    }
    if (isLiveHand(right)) {
        liveHands.push(right);
    }

    const singleHand =
        liveHands.length === 1
            ? buildSingleHandFrame(liveHands[0] ?? null, input.state.pairs)
            : { active: false, hand: null, visibleCount: 0, pairs: [] };
    const resonance =
        isLiveHand(left) && isLiveHand(right)
            ? buildVerticalResonance(left, right)
            : { active: false, strength: 0, averageGapPx: Number.POSITIVE_INFINITY, pathIndices: [] };

    const anchors = collectShapeAnchors(liveHands);
    let shape: ClosedShapeFrame = INACTIVE_CLOSED_SHAPE;
    if (anchors.length >= 3) {
        const candidate = buildClosedShape(anchors);
        if (candidate !== null) {
            const previouslyLocked = input.state.shape !== null;
            const maxGap = polygonMaxGap(candidate.points);
            const viewport = input.snapshot?.viewport ?? null;
            const minSide = viewport === null ? 0 : Math.min(viewport.width, viewport.height);
            const lockPx = Math.max(INTERACTION_LIMITS.shapeLockDistancePx, minSide * 0.34);
            const releasePx = Math.max(
                INTERACTION_LIMITS.shapeReleaseDistancePx,
                minSide * 0.46,
            );
            const maxAllowed = previouslyLocked ? releasePx : lockPx;
            const areaAllowed =
                previouslyLocked || candidate.areaPx2 > INTERACTION_LIMITS.shapeMinAreaPx2;
            if (maxGap <= maxAllowed && areaAllowed) {
                shape = candidate;
            }
        }
    }

    return {
        frame: { singleHand, resonance, shape },
        state: {
            pairs: singleHand.active
                ? singleHand.pairs
                : liveHands.length === 1
                  ? input.state.pairs
                  : [],
            shape: shape.active
                ? shape
                : liveHands.length > 0
                  ? input.state.shape
                  : null,
        },
    };
}
