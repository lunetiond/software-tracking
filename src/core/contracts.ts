
export const CONTRACT_VERSION = 1;


export interface Vec2 {
    readonly x: number;
    readonly y: number;
}

export interface Vec3 {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

export interface VideoSize {
    readonly width: number;
    readonly height: number;
}


export const MAX_HANDS = 2;
export const DETECTION_CONFIDENCE = 0.65;
export const PRESENCE_CONFIDENCE = 0.65;
export const TRACKING_CONFIDENCE = 0.55;

export const WRIST_LANDMARK_INDEX = 0;
export const INDEX_MCP_LANDMARK_INDEX = 5;
export const MIDDLE_MCP_LANDMARK_INDEX = 9;
export const PINKY_MCP_LANDMARK_INDEX = 17;

export const FINGERTIP_LANDMARK_INDICES: readonly number[] = [4, 8, 12, 16, 20];

export const PALM_CENTER_LANDMARK_INDICES: readonly number[] = [0, 5, 9, 13, 17];

export type PathId = 'a' | 'b' | 'c' | 'd' | 'e';

export const PATH_IDS: readonly PathId[] = ['a', 'b', 'c', 'd', 'e'];

export const PATH_FINGER_NAMES: Readonly<
    Record<PathId, 'thumb' | 'index' | 'middle' | 'ring' | 'pinky'>
> = {
    a: 'thumb',
    b: 'index',
    c: 'middle',
    d: 'ring',
    e: 'pinky',
};

export type HandLabel = 'left' | 'right';

export type HandPair<T> = {
    readonly left: T;
    readonly right: T;
};

export type VisibilityStatus = 'present' | 'fading' | 'lost';

export interface ProjectedLandmark {
    readonly index: number;
    readonly nx: number;
    readonly ny: number;
    readonly nz: number;
    readonly x: number;
    readonly y: number;
}

export interface WorldLandmark {
    readonly index: number;
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

export interface FingertipNode {
    readonly pathId: PathId;
    readonly landmarkIndex: number;
    readonly normalized: Vec2;
    readonly screen: Vec2;
    readonly visible: boolean;
}

export interface HandObservation {
    readonly label: HandLabel;
    readonly handednessScore: number;
    readonly status: VisibilityStatus;
    readonly isFresh: boolean;
    readonly visibleSinceMs: number;
    readonly lastSeenAtMs: number;
    readonly landmarks: readonly ProjectedLandmark[];
    readonly worldLandmarks: readonly WorldLandmark[];
    readonly fingertips: readonly FingertipNode[];
    readonly palmCenter: Vec2;
    readonly palmCenterWorld: Vec3;
    readonly palmNormalWorld: Vec3;
    readonly palmFacingCamera: boolean;
    readonly palmFacingRad: number;
    readonly verticalAxisRad: number;
}


export interface CoverCrop {
    readonly scale: number;
    readonly offsetX: number;
    readonly offsetY: number;
}

export interface SessionViewport {
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
    readonly mirror: boolean;
    readonly video: VideoSize;
    readonly crop: CoverCrop;
}

export function computeCoverCrop(
    video: VideoSize,
    viewport: { readonly width: number; readonly height: number },
): CoverCrop {
    const safeVideoWidth = video.width > 0 ? video.width : 1;
    const safeVideoHeight = video.height > 0 ? video.height : 1;
    const scale = Math.max(viewport.width / safeVideoWidth, viewport.height / safeVideoHeight);
    return {
        scale,
        offsetX: (viewport.width - safeVideoWidth * scale) / 2,
        offsetY: (viewport.height - safeVideoHeight * scale) / 2,
    };
}

export function projectNormalizedPoint(nx: number, ny: number, viewport: SessionViewport): Vec2 {
    const scale = viewport.crop.scale;
    const x = viewport.crop.offsetX + nx * viewport.video.width * scale;
    const y = viewport.crop.offsetY + ny * viewport.video.height * scale;
    return { x: viewport.mirror ? viewport.width - x : x, y };
}


export interface FrameClock {
    readonly sessionId: number;
    readonly frameId: number;
    readonly timeMs: number;
    readonly deltaMs: number;
    readonly elapsedMs: number;
    readonly targetFps: number;
}

export const TIMING = {
    snapshotFreshMs: 100,
    handFadeMs: 150,
    emaTauMs: 40,
    emaResetGapMs: 150,
    armStableMs: 250,
    morphDurationMs: 300,
    cancelGraceMs: 250,
    morphRatePerMs: 1 / 300,
    trailMs: 200,
    luminanceSampleMs: 500,
} as const;

export const ONE_EURO = {
    minCutoff: 4,
    beta: 0.25,
    dCutoff: 1.0,
    velocityLeadMs: 2,
    maxLeadFraction: 0.3,
} as const;

export const FINGER_GATE = {
    minTipToWristRatio: 0.98,
    minTipToPalmRatio: 0.9,
    backOfHandExtensionRatio: 1.12,
    minExtendedBendCos: 0.25,
    anatomyMinRatio: 0.5,
    anatomyMaxRatio: 4.2,
} as const;


export interface HandSnapshot {
    readonly contractVersion: number;
    readonly sessionId: number;
    readonly frameId: number;
    readonly videoFrameId: number;
    readonly timestampMs: number;
    readonly inferenceMs: number;
    readonly viewport: SessionViewport;
    readonly left: HandObservation | null;
    readonly right: HandObservation | null;
}

export function getHand(
    snapshot: HandSnapshot | null,
    label: HandLabel,
): HandObservation | null {
    if (snapshot === null) {
        return null;
    }
    return label === 'left' ? snapshot.left : snapshot.right;
}

export function listHands(snapshot: HandSnapshot | null): readonly HandObservation[] {
    if (snapshot === null) {
        return [];
    }
    const hands: HandObservation[] = [];
    if (snapshot.left !== null) {
        hands.push(snapshot.left);
    }
    if (snapshot.right !== null) {
        hands.push(snapshot.right);
    }
    return hands;
}

export function isHandPresent(hand: HandObservation | null): boolean {
    return hand !== null && hand.status === 'present' && hand.isFresh;
}

export function isSnapshotFresh(snapshot: HandSnapshot | null, nowMs: number): boolean {
    if (snapshot === null) {
        return false;
    }
    if (snapshot.contractVersion !== CONTRACT_VERSION) {
        return false;
    }
    return nowMs - snapshot.timestampMs <= TIMING.snapshotFreshMs;
}


export type CameraStatus = 'off' | 'starting' | 'ready' | 'error';

export type CameraErrorCode =
    | 'permission'
    | 'not-found'
    | 'busy'
    | 'constraint'
    | 'model-wasm'
    | 'webgl'
    | 'unknown';

export interface CameraError {
    readonly code: CameraErrorCode;
    readonly message: string;
    readonly detail: string | null;
    readonly recoverable: boolean;
    readonly atMs: number;
}

export interface CameraDevice {
    readonly deviceId: string;
    readonly label: string;
}

export interface CameraState {
    readonly status: CameraStatus;
    readonly generation: number;
    readonly activeDeviceId: string | null;
    readonly devices: readonly CameraDevice[];
    readonly video: VideoSize;
    readonly error: CameraError | null;
    readonly updatedAtMs: number;
}


export type GesturePhase = 'tracking' | 'arming' | 'morph_in' | 'atom' | 'morph_out';

export type GestureInvalidReason =
    | 'none'
    | 'camera-inactive'
    | 'missing-hand'
    | 'stale'
    | 'landmarks-incomplete'
    | 'lines-incomplete'
    | 'orientation'
    | 'facing'
    | 'distance'
    | 'degenerate'
    | 'outside-viewport';

export interface GestureMetrics {
    readonly palmCenter: Vec2;
    readonly palmDistancePx: number;
    readonly palmDistanceRatio: number;
    readonly minPalmDistancePx: number;
    readonly maxPalmDistancePx: number;
    readonly verticalDeviationRad: HandPair<number>;
    readonly facingDeviationRad: HandPair<number>;
    readonly verticalToleranceRad: number;
    readonly facingToleranceRad: number;
    readonly tiltRad: number;
}

export interface GestureState {
    readonly phase: GesturePhase;
    readonly progress: number;
    readonly valid: boolean;
    readonly reasons: readonly GestureInvalidReason[];
    readonly armedHeldMs: number;
    readonly invalidHeldMs: number;
    readonly metrics: GestureMetrics;
    readonly updatedAtMs: number;
}

export const GESTURE_LIMITS = {
    minPalmDistancePx: 120,
    atomMinPalmDistanceRatio: 0.38,
    atomMinVisiblePaths: 4,
    maxPalmDistanceRatio: 1,
    facingToleranceDeg: 30,
    verticalToleranceDegMin: 10,
    verticalToleranceDegMax: 45,
    verticalToleranceDegDefault: 25,
} as const;

export const INTERACTION_LIMITS = {
    singleHandMinPairDistancePx: 35,
    singleHandPairHysteresisPx: 15,
    singleHandMinVisibleTips: 2,
    resonanceMaxGapPx: 60,
    shapeLockDistancePx: 240,
    shapeReleaseDistancePx: 320,
    shapeMinAreaPx2: 900,
} as const;

export const TRACKING_GATE = {
    minConsecutiveFrames: 2,
    maxMissingFrames: 4,
} as const;


export interface PalmMetrics {
    readonly center: Vec2;
    readonly distancePx: number;
    readonly radiusPx: number;
    readonly semiMinorPx: number;
    readonly tiltRad: number;
    readonly orbitSpeedRadPerSec: number;
    readonly atomScale: number;
    readonly spanRatio: number;
}

export interface OrbitTransformDeg {
    readonly pathId: PathId;
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

export const ORBIT_TRANSFORMS: readonly OrbitTransformDeg[] = [
    { pathId: 'a', x: 0, y: 0, z: 0 },
    { pathId: 'b', x: 60, y: 0, z: 0 },
    { pathId: 'c', x: 0, y: 60, z: 0 },
    { pathId: 'd', x: 45, y: 45, z: 0 },
    { pathId: 'e', x: -45, y: 45, z: 30 },
];

export interface ProjectedOrbitSample {
    readonly pathId: PathId;
    readonly orbitIndex: number;
    readonly t: number;
    readonly point: Vec2;
}

export interface ElectronState {
    readonly orbitIndex: number;
    readonly angleRad: number;
    readonly point: Vec2;
}

export interface AtomFrame {
    readonly phase: GesturePhase;
    readonly active: boolean;
    readonly progress: number;
    readonly scale: number;
    readonly metrics: PalmMetrics;
    readonly orbits: readonly OrbitTransformDeg[];
    readonly samplesPerOrbit: number;
    readonly samples: readonly ProjectedOrbitSample[];
    readonly electrons: readonly ElectronState[];
    readonly nucleusCount: number;
    readonly nucleusGlow: number;
}

export const ATOM_SPEC = {
    fovDeg: 45,
    cameraZ: 10,
    near: 0.1,
    far: 100,
    radiusRatio: 0.35,
    minRadiusPx: 24,
    maxRadiusViewportRatio: 0.28,
    semiMinorRatio: 0.65,
    nucleusCount: 7,
    electronsPerOrbit: 2,
    orbitSampleCount: 40,
    electronSpeedNear: 8,
    electronSpeedFar: 2,
} as const;

export const LINE_SPEC = {
    baseWidthPx: 2,
    glowRadiusPx: 24,
    pulseCyclesPerSecond: 0.5,
    crosshairSizePx: 8,
    crosshairDegPerSecond: 15,
    maxThicknessMultiplier: 2,
} as const;

export const RENDER_LIMITS = {
    maxDpr: 1.5,
} as const;

export const UI_SPEC = {
    hudOffsetPx: 16,
    commandBarBottomPx: 16,
    buttonSizePx: 36,
    drawerWidthPx: 260,
    iconSizePx: 16,
    iconStrokePx: 1.5,
} as const;

export type AppMode = 'tracking' | 'atom' | 'polygon';

export interface UiState {
    readonly hudHidden: boolean;
    readonly drawerOpen: boolean;
}


export interface TipAnchor {
    readonly pathId: PathId;
    readonly screen: Vec2;
}

export interface SingleHandPair {
    readonly a: TipAnchor;
    readonly b: TipAnchor;
    readonly distancePx: number;
}

export interface SingleHandFrame {
    readonly active: boolean;
    readonly hand: HandLabel | null;
    readonly visibleCount: number;
    readonly pairs: readonly SingleHandPair[];
}

export interface ResonanceFrame {
    readonly active: boolean;
    readonly strength: number;
    readonly averageGapPx: number;
    readonly pathIndices: readonly number[];
}

export interface ClosedShapeFrame {
    readonly active: boolean;
    readonly pathIds: readonly PathId[];
    readonly points: readonly Vec2[];
    readonly areaPx2: number;
    readonly centroid: Vec2;
    readonly tiltRad: number;
}

export interface InteractionFrame {
    readonly singleHand: SingleHandFrame;
    readonly resonance: ResonanceFrame;
    readonly shape: ClosedShapeFrame;
}

export interface RenderFrame {
    readonly contractVersion: number;
    readonly clock: FrameClock;
    readonly viewport: SessionViewport;
    readonly snapshot: HandSnapshot | null;
    readonly camera: CameraState;
    readonly gesture: GestureState;
    readonly atom: AtomFrame;
    readonly interaction: InteractionFrame;
    readonly mode: AppMode;
    readonly visual: VisualConfig;
}


export type BuiltinPresetId = 'cyber-neon' | 'quantum-ice' | 'solar-plasma';

export type PresetId = BuiltinPresetId | 'custom';

export type Palette = readonly [string, string, string, string, string];

export type DimMode = 'normal' | 'dim50';

export type FpsTarget = 30 | 60;

export type FxMode = 'standard' | 'complex';

export interface VisualConfig {
    readonly paletteId: PresetId;
    readonly palette: Palette;
    readonly lineWidthPx: number;
    readonly glowPercent: number;
    readonly showFingertipNodes: boolean;
    readonly dimMode: DimMode;
    readonly mirror: boolean;
    readonly fpsTarget: FpsTarget;
    readonly fxMode: FxMode;
}

export interface GestureConfig {
    readonly verticalToleranceDeg: number;
    readonly atomScale: number;
}

export interface ConfigState {
    readonly visual: VisualConfig;
    readonly gesture: GestureConfig;
    readonly revision: number;
}

export interface ConfigPatch {
    readonly visual?: Partial<VisualConfig>;
    readonly gesture?: Partial<GestureConfig>;
}

export interface RangeSpec {
    readonly min: number;
    readonly max: number;
    readonly step: number;
}

export interface PresetDefinition {
    readonly id: BuiltinPresetId;
    readonly label: string;
    readonly palette: Palette;
}

export interface ConfigStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export interface ConfigStoreDeps {
    readonly storage?: ConfigStorage | null;
    readonly initialState?: ConfigState;
}

export interface ConfigStore extends Observable<ConfigState> {
    getState(): ConfigState;
    patch(patch: ConfigPatch): ConfigState;
    selectPreset(presetId: BuiltinPresetId): ConfigState;
    setPathColor(pathId: PathId, hex: string): ConfigState;
    cyclePreset(): ConfigState;
    toggleMirror(): ConfigState;
    cycleDim(): ConfigState;
    toggleFx(): ConfigState;
    reset(): ConfigState;
    readonly storageKey: string;
}


export type AppCommand =
    | { readonly type: 'camera.start' }
    | { readonly type: 'camera.stop' }
    | { readonly type: 'camera.cycle-source' }
    | { readonly type: 'config.patch'; readonly patch: ConfigPatch }
    | { readonly type: 'config.select-preset'; readonly presetId: BuiltinPresetId }
    | { readonly type: 'config.cycle-preset' }
    | { readonly type: 'config.set-path-color'; readonly pathId: PathId; readonly hex: string }
    | { readonly type: 'config.reset' }
    | { readonly type: 'view.toggle-mirror' }
    | { readonly type: 'view.cycle-dim' }
    | { readonly type: 'view.toggle-fx' }
    | { readonly type: 'ui.toggle-hud' }
    | { readonly type: 'ui.toggle-drawer' };

export type AppCommandType = AppCommand['type'];

export interface CommandSink {
    dispatch(command: AppCommand): void;
}

export type Unsubscribe = () => void;

export type Listener<T> = (value: T) => void;

export interface Observable<T> {
    subscribe(listener: Listener<T>): Unsubscribe;
}


export interface AppState {
    readonly camera: CameraState;
    readonly config: ConfigState;
    readonly ui: UiState;
    readonly gesture: GestureState;
    readonly mode: AppMode;
    readonly hands: number;
    readonly interaction: InteractionFrame;
}


export interface CameraService extends Observable<CameraState> {
    getState(): CameraState;
    start(): Promise<void>;
    stop(): void;
    cycleSource(): Promise<void>;
    getVideoElement(): HTMLVideoElement | null;
    applyFrameRate(fps: FpsTarget): Promise<void>;
    dispose(): void;
}

export interface CameraServiceDeps {
    readonly onDevicesChanged?: (devices: readonly CameraDevice[]) => void;
}

export type CreateCameraService = (deps?: CameraServiceDeps) => CameraService;

export interface HandTracker {
    init(): Promise<void>;
    detect(
        video: HTMLVideoElement,
        viewport: SessionViewport,
        sessionId: number,
        videoFrameId: number,
        timeMs: number,
    ): HandSnapshot | null;
    reset(): void;
    dispose(): void;
}

export interface HandTrackerDeps {
    readonly wasmBasePath: string;
    readonly modelPath: string;
}

export type CreateHandTracker = (deps: HandTrackerDeps) => HandTracker;

export type FrameListener = (frame: RenderFrame) => void;

export interface FrameLoopDeps {
    readonly computeFrame: (clock: FrameClock) => RenderFrame | null;
    readonly targetFps?: FpsTarget;
}

export interface FrameLoop {
    start(): void;
    stop(): void;
    isRunning(): boolean;
    setTargetFps(fps: FpsTarget): void;
    subscribe(listener: FrameListener): Unsubscribe;
}

export type CreateFrameLoop = (deps: FrameLoopDeps) => FrameLoop;

export interface AppStore extends Observable<AppState> {
    getState(): AppState;
    dispatch(command: AppCommand): void;
    setSnapshot(snapshot: HandSnapshot | null): void;
    dispose(): void;
}

export interface AppStoreDeps {
    readonly camera: CameraService;
    readonly tracker: HandTracker;
    readonly config: ConfigStore;
}

export type CreateAppStore = (deps: AppStoreDeps) => AppStore;

export interface LinesRenderer {
    resize(viewport: SessionViewport): void;
    render(frame: RenderFrame): void;
    clear(): void;
    dispose(): void;
}

export interface LinesRendererDeps {
    readonly canvas: HTMLCanvasElement;
}

export type CreateLinesRenderer = (deps: LinesRendererDeps) => LinesRenderer;

export interface AtomRenderer {
    resize(viewport: SessionViewport): void;
    render(frame: RenderFrame): void;
    clear(): void;
    dispose(): void;
}

export interface AtomRendererDeps {
    readonly canvas: HTMLCanvasElement;
}

export type CreateAtomRenderer = (deps: AtomRendererDeps) => AtomRenderer;

export interface Compositor {
    resize(viewport: SessionViewport): void;
    render(frame: RenderFrame): void;
    dispose(): void;
}

export interface CompositorDeps {
    readonly lines: LinesRenderer;
    readonly atom: AtomRenderer;
}

export type CreateCompositor = (deps: CompositorDeps) => Compositor;

export interface ControlPanel {
    mount(root: Element): void;
    render(state: AppState): void;
    dispose(): void;
}

export interface ControlPanelDeps {
    readonly commands: CommandSink;
}

export type CreateControlPanel = (deps: ControlPanelDeps) => ControlPanel;


export function degToRad(deg: number): number {
    return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
    return (rad * 180) / Math.PI;
}

export function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) {
        return min;
    }
    if (value < min) {
        return min;
    }
    if (value > max) {
        return max;
    }
    return value;
}

export function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

export function smoothstep(t: number): number {
    const clamped = clamp(t, 0, 1);
    return clamped * clamped * (3 - 2 * clamped);
}
