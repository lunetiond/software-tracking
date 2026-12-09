
import type {
    Category,
    HandLandmarker,
    HandLandmarkerResult,
    Landmark,
    NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import {
    CONTRACT_VERSION,
    DETECTION_CONFIDENCE,
    FINGERTIP_LANDMARK_INDICES,
    MAX_HANDS,
    PALM_CENTER_LANDMARK_INDICES,
    PATH_IDS,
    PRESENCE_CONFIDENCE,
    TIMING,
    TRACKING_CONFIDENCE,
    TRACKING_GATE,
    projectNormalizedPoint,
    type FingertipNode,
    type HandLabel,
    type HandObservation,
    type HandSnapshot,
    type HandTracker,
    type HandTrackerDeps,
    type ProjectedLandmark,
    type SessionViewport,
    type Vec2,
    type VisibilityStatus,
} from './contracts.ts';
import {
    applyOneEuroVec3InPlace,
    computeHandAnatomy,
    computePalmCenter,
    computePalmCenterWorld,
    computePalmFacingRad,
    computePalmNormalWorld,
    computeVerticalAxisRad,
    countExtendedFingerCandidates,
    createOneEuroVec3State,
    evaluateFingertipVisibility,
    resolvePalmFacingCamera,
    seedOneEuroVec3InPlace,
    type OneEuroVec3State,
} from './geometry.ts';

const LANDMARK_COUNT = 21;
const VIDEO_HAVE_CURRENT_DATA = 2;
const SLOT_SWITCH_MARGIN_PX = 60;
const REACQUIRE_BLEND = 0.6;
const MIN_EXTENDED_FINGERS = 2;
const TIP_VISIBLE_HOLD_MS = 0;
const TIP_HIDDEN_HOLD_MS = 60;

export type TrackerErrorCode = 'model-wasm' | 'webgl' | 'unknown';

export class TrackerInitError extends Error {
    readonly code: TrackerErrorCode;

    constructor(code: TrackerErrorCode, message: string, cause?: unknown) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'TrackerInitError';
        this.code = code;
    }
}

export interface HandTrackerHandle extends HandTracker {
    readonly delegate: 'GPU' | 'CPU' | null;
}

interface MutableVec3 {
    x: number;
    y: number;
    z: number;
}

interface MutableProjectedLandmark {
    index: number;
    nx: number;
    ny: number;
    nz: number;
    x: number;
    y: number;
}

interface MutableWorldLandmark {
    index: number;
    x: number;
    y: number;
    z: number;
}

interface ScreenSource {
    readonly landmarks: readonly NormalizedLandmark[];
}

interface RawHand extends ScreenSource {
    readonly label: HandLabel;
    readonly score: number;
    readonly world: readonly Landmark[];
    readonly palmScreen: Vec2;
    readonly anatomyValid: boolean;
    readonly plausible: boolean;
}

interface LabelTrack {
    visibleSinceMs: number;
    lastSeenAtMs: number;
    readonly norm: MutableVec3[];
    readonly world: MutableVec3[];
    readonly normInput: MutableVec3[];
    readonly worldInput: MutableVec3[];
    readonly normFilter: OneEuroVec3State[];
    readonly worldFilter: OneEuroVec3State[];
    readonly landmarks: MutableProjectedLandmark[];
    readonly worldLandmarks: MutableWorldLandmark[];
    readonly tipVisible: Uint8Array;
    readonly tipVisibleSinceMs: Float64Array;
    readonly tipHiddenSinceMs: Float64Array;
    hasData: boolean;
    lastObservation: HandObservation | null;
    lastPalmScreen: Vec2 | null;
    handedness: HandLabel | null;
    presenceFrames: number;
    absenceFrames: number;
    confirmed: boolean;
}

function nowMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

function makeVec3Array(): MutableVec3[] {
    const points: MutableVec3[] = [];
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        points.push({ x: 0, y: 0, z: 0 });
    }
    return points;
}

function makeFilterArray(): OneEuroVec3State[] {
    const states: OneEuroVec3State[] = [];
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        states.push(createOneEuroVec3State());
    }
    return states;
}

function makeProjectedArray(): MutableProjectedLandmark[] {
    const points: MutableProjectedLandmark[] = [];
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        points.push({ index, nx: 0, ny: 0, nz: 0, x: 0, y: 0 });
    }
    return points;
}

function makeWorldArray(): MutableWorldLandmark[] {
    const points: MutableWorldLandmark[] = [];
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        points.push({ index, x: 0, y: 0, z: 0 });
    }
    return points;
}

function createTrack(): LabelTrack {
    return {
        visibleSinceMs: 0,
        lastSeenAtMs: 0,
        norm: makeVec3Array(),
        world: makeVec3Array(),
        normInput: makeVec3Array(),
        worldInput: makeVec3Array(),
        normFilter: makeFilterArray(),
        worldFilter: makeFilterArray(),
        landmarks: makeProjectedArray(),
        worldLandmarks: makeWorldArray(),
        tipVisible: new Uint8Array(PATH_IDS.length),
        tipVisibleSinceMs: new Float64Array(PATH_IDS.length).fill(-1),
        tipHiddenSinceMs: new Float64Array(PATH_IDS.length).fill(-1),
        hasData: false,
        lastObservation: null,
        lastPalmScreen: null,
        handedness: null,
        presenceFrames: 0,
        absenceFrames: 0,
        confirmed: false,
    };
}

function labelFromCategory(category: Category | undefined): HandLabel | null {
    if (category === undefined) {
        return null;
    }
    const name = category.categoryName.trim().toLowerCase();
    if (name === 'left') {
        return 'left';
    }
    if (name === 'right') {
        return 'right';
    }
    return null;
}

function copyNormInput(
    target: MutableVec3[],
    source: readonly NormalizedLandmark[],
): void {
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        const point = source[index];
        const output = target[index];
        if (output === undefined) {
            continue;
        }
        if (point === undefined) {
            output.x = 0;
            output.y = 0;
            output.z = 0;
            continue;
        }
        output.x = point.x;
        output.y = point.y;
        output.z = point.z;
    }
}

function copyWorldInput(target: MutableVec3[], source: readonly Landmark[]): void {
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        const point = source[index];
        const output = target[index];
        if (output === undefined) {
            continue;
        }
        if (point === undefined) {
            output.x = 0;
            output.y = 0;
            output.z = 0;
            continue;
        }
        output.x = point.x;
        output.y = -point.y;
        output.z = -point.z;
    }
}

function filterLandmarksInPlace(
    states: readonly OneEuroVec3State[],
    source: readonly MutableVec3[],
    dtMs: number,
    output: readonly MutableVec3[],
    reacquire: boolean,
): void {
    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        const state = states[index];
        const point = source[index];
        const target = output[index];
        if (state === undefined || point === undefined || target === undefined) {
            continue;
        }
        if (reacquire) {
            seedOneEuroVec3InPlace(state, point, REACQUIRE_BLEND, target);
        } else {
            applyOneEuroVec3InPlace(state, point, dtMs, target);
        }
    }
}

function stabilizeTipVisibility(
    track: LabelTrack,
    flags: readonly boolean[],
    timeMs: number,
): readonly boolean[] {
    const result: boolean[] = [];
    for (let index = 0; index < PATH_IDS.length; index += 1) {
        const visible = track.tipVisible[index] === 1;
        const rawVisible = flags[index] ?? false;
        if (rawVisible) {
            track.tipHiddenSinceMs[index] = -1;
            if (!visible) {
                if (track.tipVisibleSinceMs[index] < 0) {
                    track.tipVisibleSinceMs[index] = timeMs;
                }
                if (timeMs - track.tipVisibleSinceMs[index] >= TIP_VISIBLE_HOLD_MS) {
                    track.tipVisible[index] = 1;
                    track.tipVisibleSinceMs[index] = -1;
                }
            }
        } else {
            track.tipVisibleSinceMs[index] = -1;
            if (visible) {
                if (track.tipHiddenSinceMs[index] < 0) {
                    track.tipHiddenSinceMs[index] = timeMs;
                }
                if (timeMs - track.tipHiddenSinceMs[index] >= TIP_HIDDEN_HOLD_MS) {
                    track.tipVisible[index] = 0;
                    track.tipHiddenSinceMs[index] = -1;
                }
            }
        }
        result.push(track.tipVisible[index] === 1);
    }
    return result;
}

function palmCenterScreen(raw: ScreenSource, viewport: SessionViewport): Vec2 {
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const index of PALM_CENTER_LANDMARK_INDICES) {
        const point = raw.landmarks[index];
        if (point === undefined) {
            continue;
        }
        const projected = projectNormalizedPoint(point.x, point.y, viewport);
        sx += projected.x;
        sy += projected.y;
        count += 1;
    }
    if (count === 0) {
        return { x: Number.POSITIVE_INFINITY, y: Number.POSITIVE_INFINITY };
    }
    return { x: sx / count, y: sy / count };
}

export function buildFingertipNodes(
    landmarks: readonly ProjectedLandmark[],
    fingerVisible: readonly boolean[],
    anatomyValid: boolean,
): readonly FingertipNode[] {
    const fingertips: FingertipNode[] = [];
    for (let index = 0; index < PATH_IDS.length; index += 1) {
        const pathId = PATH_IDS[index];
        const landmarkIndex = FINGERTIP_LANDMARK_INDICES[index];
        if (pathId === undefined || landmarkIndex === undefined) {
            continue;
        }
        const point = landmarks[landmarkIndex];
        if (point === undefined) {
            continue;
        }
        fingertips.push({
            pathId,
            landmarkIndex,
            normalized: { x: point.nx, y: point.ny },
            screen: { x: point.x, y: point.y },
            visible: anatomyValid && (fingerVisible[index] ?? false),
        });
    }
    return fingertips;
}

function projectObservation(
    track: LabelTrack,
    slot: HandLabel,
    handedness: HandLabel,
    score: number,
    status: VisibilityStatus,
    isFresh: boolean,
    viewport: SessionViewport,
    anatomyValid: boolean,
    timeMs: number,
): HandObservation | null {
    if (!track.hasData) {
        return null;
    }
    const norm = track.norm;
    const world = track.world;
    const landmarks = track.landmarks;
    const worldLandmarks = track.worldLandmarks;

    for (let index = 0; index < LANDMARK_COUNT; index += 1) {
        const point = norm[index];
        const projected = landmarks[index];
        const worldPoint = world[index];
        const worldTarget = worldLandmarks[index];
        if (
            point === undefined ||
            projected === undefined ||
            worldPoint === undefined ||
            worldTarget === undefined
        ) {
            continue;
        }
        const screen = projectNormalizedPoint(point.x, point.y, viewport);
        projected.index = index;
        projected.nx = point.x;
        projected.ny = point.y;
        projected.nz = point.z;
        projected.x = screen.x;
        projected.y = screen.y;
        worldTarget.index = index;
        worldTarget.x = worldPoint.x;
        worldTarget.y = worldPoint.y;
        worldTarget.z = worldPoint.z;
    }

    const palmCenter = computePalmCenter(landmarks);
    const palmCenterWorld = computePalmCenterWorld(worldLandmarks);
    const palmNormalWorld = computePalmNormalWorld(worldLandmarks);
    const palmFacingCamera = resolvePalmFacingCamera(handedness, palmNormalWorld);
    const fingerVisible = evaluateFingertipVisibility(
        worldLandmarks,
        palmCenterWorld,
        palmFacingCamera,
    );
    const stableVisible = stabilizeTipVisibility(track, fingerVisible, timeMs);
    const fingertips = buildFingertipNodes(landmarks, stableVisible, anatomyValid);

    return {
        label: slot,
        handednessScore: score,
        status,
        isFresh,
        visibleSinceMs: track.visibleSinceMs,
        lastSeenAtMs: track.lastSeenAtMs,
        landmarks,
        worldLandmarks,
        fingertips,
        palmCenter,
        palmCenterWorld,
        palmNormalWorld,
        palmFacingCamera,
        palmFacingRad: computePalmFacingRad(palmNormalWorld),
        verticalAxisRad: computeVerticalAxisRad(worldLandmarks),
    };
}

function pickHands(
    result: {
        readonly landmarks: readonly (readonly NormalizedLandmark[])[];
        readonly worldLandmarks: readonly (readonly Landmark[])[];
        readonly handedness: readonly (readonly Category[])[];
    },
    viewport: SessionViewport,
): readonly RawHand[] {
    const collected: RawHand[] = [];
    const count = Math.min(
        result.landmarks.length,
        result.worldLandmarks.length,
        result.handedness.length,
    );
    for (let index = 0; index < count; index += 1) {
        const landmarks = result.landmarks[index];
        const world = result.worldLandmarks[index];
        const categories = result.handedness[index];
        if (landmarks === undefined || world === undefined || categories === undefined) {
            continue;
        }
        const top = categories[0] as Category | undefined;
        const label = labelFromCategory(top);
        if (label === null || top === undefined) {
            continue;
        }
        const raw: ScreenSource = { landmarks };
        const anatomyValid = computeHandAnatomy(world).valid;
        const plausible =
            anatomyValid &&
            countExtendedFingerCandidates(world) >= MIN_EXTENDED_FINGERS;
        collected.push({
            label,
            score: top.score,
            landmarks,
            world,
            palmScreen: palmCenterScreen(raw, viewport),
            anatomyValid,
            plausible,
        });
    }
    collected.sort((a, b) => {
        if (a.plausible !== b.plausible) {
            return a.plausible ? -1 : 1;
        }
        return b.score - a.score;
    });
    return collected.slice(0, MAX_HANDS);
}

function screenDistance(a: Vec2, b: Vec2): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
}

export function shouldSwapSlots(
    first: Vec2,
    second: Vec2,
    leftAnchor: Vec2 | null,
    rightAnchor: Vec2 | null,
    marginPx: number = SLOT_SWITCH_MARGIN_PX,
): boolean {
    if (leftAnchor === null || rightAnchor === null) {
        return false;
    }
    const direct =
        screenDistance(first, leftAnchor) + screenDistance(second, rightAnchor);
    const swapped =
        screenDistance(first, rightAnchor) + screenDistance(second, leftAnchor);
    return swapped + marginPx < direct;
}

interface SlotAssignment {
    readonly left: RawHand | null;
    readonly right: RawHand | null;
}

function assignHandsToSlots(
    hands: readonly RawHand[],
    viewport: SessionViewport,
    leftTrack: LabelTrack,
    rightTrack: LabelTrack,
): SlotAssignment {
    if (hands.length === 0) {
        return { left: null, right: null };
    }
    if (hands.length === 1) {
        const only = hands[0] as RawHand;
        if (leftTrack.confirmed && !rightTrack.confirmed) {
            return { left: only, right: null };
        }
        if (rightTrack.confirmed && !leftTrack.confirmed) {
            return { left: null, right: only };
        }
        const center = viewport.width / 2;
        return only.palmScreen.x < center
            ? { left: only, right: null }
            : { left: null, right: only };
    }
    const ordered = [...hands].sort((a, b) => a.palmScreen.x - b.palmScreen.x);
    const first = ordered[0] as RawHand;
    const second = ordered[1] as RawHand;
    if (shouldSwapSlots(first.palmScreen, second.palmScreen, leftTrack.lastPalmScreen, rightTrack.lastPalmScreen)) {
        return { left: second, right: first };
    }
    return { left: first, right: second };
}

function classifyTrackerError(error: unknown, cpuStage: boolean): TrackerErrorCode {
    const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (message.includes('wasm') || message.includes('fileset') || message.includes('model')) {
        return 'model-wasm';
    }
    if (
        message.includes('webgl') ||
        message.includes('gpu') ||
        message.includes('context') ||
        message.includes('delegate')
    ) {
        return 'webgl';
    }
    return cpuStage ? 'unknown' : 'webgl';
}

async function createLandmarker(
    wasmBasePath: string,
    modelPath: string,
    delegate: 'GPU' | 'CPU',
): Promise<HandLandmarker> {
    const vision = await import('@mediapipe/tasks-vision');
    const fileset = await vision.FilesetResolver.forVisionTasks(wasmBasePath);
    return vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: {
            modelAssetPath: modelPath,
            delegate,
        },
        runningMode: 'VIDEO',
        numHands: MAX_HANDS,
        minHandDetectionConfidence: DETECTION_CONFIDENCE,
        minHandPresenceConfidence: PRESENCE_CONFIDENCE,
        minTrackingConfidence: TRACKING_CONFIDENCE,
    });
}

export function createHandTracker(deps: HandTrackerDeps): HandTrackerHandle {
    let landmarker: HandLandmarker | null = null;
    let initPromise: Promise<void> | null = null;
    let disposed = false;
    let delegateUsed: 'GPU' | 'CPU' | null = null;

    let snapshotFrameId = 0;
    let sessionId = -1;
    let lastInferenceMs = -1;
    let lastVideoFrameId = -1;
    let lastSnapshot: HandSnapshot | null = null;

    let leftTrack: LabelTrack = createTrack();
    let rightTrack: LabelTrack = createTrack();

    const trackFor = (label: HandLabel): LabelTrack => (label === 'left' ? leftTrack : rightTrack);

    const clearTracks = (): void => {
        leftTrack = createTrack();
        rightTrack = createTrack();
        lastSnapshot = null;
        lastVideoFrameId = -1;
    };

    const init = (): Promise<void> => {
        if (disposed) {
            return Promise.resolve();
        }
        if (landmarker !== null) {
            return Promise.resolve();
        }
        if (initPromise !== null) {
            return initPromise;
        }
        const run = async (): Promise<void> => {
            try {
                landmarker = await createLandmarker(deps.wasmBasePath, deps.modelPath, 'GPU');
                delegateUsed = 'GPU';
            } catch (gpuError) {
                try {
                    landmarker = await createLandmarker(deps.wasmBasePath, deps.modelPath, 'CPU');
                    delegateUsed = 'CPU';
                } catch (cpuError) {
                    const code = classifyTrackerError(cpuError, true);
                    throw new TrackerInitError(
                        code,
                        'gagal memuat model hand landmarker',
                        cpuError ?? gpuError,
                    );
                }
            }
            if (disposed) {
                landmarker?.close();
                landmarker = null;
            }
        };
        initPromise = run().catch((error: unknown) => {
            initPromise = null;
            throw error;
        });
        return initPromise;
    };

    const detect = (
        video: HTMLVideoElement,
        viewport: SessionViewport,
        nextSessionId: number,
        videoFrameId: number,
        timeMs: number,
    ): HandSnapshot | null => {
        if (disposed || landmarker === null) {
            return null;
        }
        if (video.readyState < VIDEO_HAVE_CURRENT_DATA || video.videoWidth <= 0) {
            return null;
        }

        if (nextSessionId !== sessionId) {
            sessionId = nextSessionId;
            clearTracks();
        }

        if (videoFrameId === lastVideoFrameId && lastSnapshot !== null) {
            return lastSnapshot;
        }

        const startedAt = nowMs();
        let timestamp = Math.floor(timeMs);
        if (timestamp <= lastInferenceMs) {
            timestamp = lastInferenceMs + 1;
        }

        let result: HandLandmarkerResult;
        try {
            result = landmarker.detectForVideo(video, timestamp);
        } catch {
            return null;
        }
        lastInferenceMs = timestamp;
        lastVideoFrameId = videoFrameId;
        const inferenceMs = Math.max(0, nowMs() - startedAt);

        const rawHands = pickHands(result, viewport);
        const assignment = assignHandsToSlots(rawHands, viewport, leftTrack, rightTrack);
        const slots: readonly HandLabel[] = ['left', 'right'];

        for (const slot of slots) {
            const track = trackFor(slot);
            const raw = slot === 'left' ? assignment.left : assignment.right;
            let accepted: RawHand | null = raw ?? null;
            if (
                accepted !== null &&
                (!accepted.anatomyValid ||
                    accepted.landmarks.length < LANDMARK_COUNT ||
                    accepted.world.length < LANDMARK_COUNT)
            ) {
                accepted = null;
            }
            if (accepted !== null && !accepted.plausible) {
                const maxContinuityPx = Math.max(
                    160,
                    Math.min(viewport.width, viewport.height) * 0.25,
                );
                const nearConfirmedTrack =
                    track.confirmed &&
                    track.hasData &&
                    track.lastPalmScreen !== null &&
                    screenDistance(accepted.palmScreen, track.lastPalmScreen) <=
                        maxContinuityPx;
                if (!nearConfirmedTrack) {
                    accepted = null;
                }
            }

            if (accepted === null) {
                track.presenceFrames = 0;
                track.absenceFrames += 1;
                continue;
            }

            track.absenceFrames = 0;
            track.presenceFrames += 1;
            track.handedness = accepted.label;
            track.lastPalmScreen = accepted.palmScreen;
            if (!track.confirmed && track.presenceFrames < TRACKING_GATE.minConsecutiveFrames) {
                continue;
            }
            track.confirmed = true;

            const hasHistory = track.hasData && track.lastSeenAtMs > 0;
            const gap = hasHistory
                ? Math.max(0, timeMs - track.lastSeenAtMs)
                : Number.POSITIVE_INFINITY;
            const reacquire = hasHistory && gap > TIMING.emaResetGapMs;
            const dtMs = hasHistory ? Math.min(gap, TIMING.emaTauMs) : 0;

            copyNormInput(track.normInput, accepted.landmarks);
            copyWorldInput(track.worldInput, accepted.world);

            if (track.lastObservation === null) {
                track.visibleSinceMs = timeMs;
            }

            filterLandmarksInPlace(
                track.normFilter,
                track.normInput,
                dtMs,
                track.norm,
                reacquire,
            );
            filterLandmarksInPlace(
                track.worldFilter,
                track.worldInput,
                dtMs,
                track.world,
                reacquire,
            );
            track.hasData = true;
            track.lastSeenAtMs = timeMs;

            const observation = projectObservation(
                track,
                slot,
                accepted.label,
                accepted.score,
                'present',
                true,
                viewport,
                accepted.anatomyValid,
                timeMs,
            );
            track.lastObservation = observation;
        }

        const resolveSide = (slot: HandLabel): HandObservation | null => {
            const track = trackFor(slot);
            const held = track.lastObservation;
            if (track.confirmed && held !== null) {
                if (track.absenceFrames === 0) {
                    return held;
                }
                if (track.absenceFrames < TRACKING_GATE.maxMissingFrames) {
                    const age = Math.max(0, timeMs - track.lastSeenAtMs);
                    const faded: HandObservation = {
                        ...held,
                        status: 'fading',
                        isFresh: age <= TIMING.snapshotFreshMs,
                    };
                    track.lastObservation = faded;
                    return faded;
                }
            }
            track.confirmed = false;
            track.hasData = false;
            track.lastObservation = null;
            track.lastPalmScreen = null;
            track.tipVisible.fill(0);
            track.tipVisibleSinceMs.fill(-1);
            track.tipHiddenSinceMs.fill(-1);
            return null;
        };

        const left = resolveSide('left');
        const right = resolveSide('right');

        snapshotFrameId += 1;
        const snapshot: HandSnapshot = {
            contractVersion: CONTRACT_VERSION,
            sessionId: nextSessionId,
            frameId: snapshotFrameId,
            videoFrameId,
            timestampMs: timeMs,
            inferenceMs,
            viewport,
            left,
            right,
        };
        lastSnapshot = snapshot;
        return snapshot;
    };

    const reset = (): void => {
        clearTracks();
        sessionId = -1;
    };

    const dispose = (): void => {
        if (disposed) {
            return;
        }
        disposed = true;
        clearTracks();
        if (landmarker !== null) {
            try {
                landmarker.close();
            } catch {
            }
            landmarker = null;
        }
        initPromise = null;
        delegateUsed = null;
    };

    return {
        init,
        detect,
        reset,
        dispose,
        get delegate(): 'GPU' | 'CPU' | null {
            return delegateUsed;
        },
    };
}
