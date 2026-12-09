
import {
    LINE_SPEC,
    PATH_IDS,
    RENDER_LIMITS,
    TIMING,
    clamp,
    getHand,
    smoothstep,
    type CreateLinesRenderer,
    type HandObservation,
    type LinesRenderer,
    type PathId,
    type ProjectedOrbitSample,
    type RenderFrame,
    type SessionViewport,
    type Vec2,
} from '../core/contracts.ts';

const TIP_COUNT = 5;
const CORE_CAPACITY = 16;

const PATH_INDEX_BY_ID: Readonly<Record<PathId, number>> = {
    a: 0,
    b: 1,
    c: 2,
    d: 3,
    e: 4,
};

const MAX_TIP_TRAVEL_PX_PER_MS = 8;
const MAX_INTERPOLATION_GAP_MS = 180;
const MAX_INTERPOLATION_DELAY_MS = 16;
const WAVE_MIN_LENGTH_PX = 18;
const WAVE_MIN_STEPS = 6;
const WAVE_MAX_STEPS = 28;
const WAVE_STEP_PX = 8;
const PULSE_MIN_LENGTH_PX = 18;
const SPARK_MIN_LENGTH_PX = 24;

interface HandTrack {
    readonly x: Float32Array;
    readonly y: Float32Array;
    readonly visible: Uint8Array;
    readonly fromX: Float32Array;
    readonly fromY: Float32Array;
    readonly toX: Float32Array;
    readonly toY: Float32Array;
    has: boolean;
    present: boolean;
    seenAtMs: number;
    snapshotFrameId: number;
    snapshotSessionId: number;
    fromMs: number;
    toMs: number;
    viewportWidth: number;
    viewportHeight: number;
    videoWidth: number;
    videoHeight: number;
    cropScale: number;
    cropOffsetX: number;
    cropOffsetY: number;
    mirror: boolean;
}

function makeTrack(): HandTrack {
    return {
        x: new Float32Array(TIP_COUNT),
        y: new Float32Array(TIP_COUNT),
        visible: new Uint8Array(TIP_COUNT),
        fromX: new Float32Array(TIP_COUNT),
        fromY: new Float32Array(TIP_COUNT),
        toX: new Float32Array(TIP_COUNT),
        toY: new Float32Array(TIP_COUNT),
        has: false,
        present: false,
        seenAtMs: 0,
        snapshotFrameId: -1,
        snapshotSessionId: -1,
        fromMs: 0,
        toMs: 0,
        viewportWidth: 0,
        viewportHeight: 0,
        videoWidth: 0,
        videoHeight: 0,
        cropScale: 1,
        cropOffsetX: 0,
        cropOffsetY: 0,
        mirror: true,
    };
}

function freezeInterpolation(track: HandTrack): void {
    for (let index = 0; index < TIP_COUNT; index += 1) {
        track.fromX[index] = track.toX[index];
        track.fromY[index] = track.toY[index];
    }
    track.fromMs = track.toMs;
}

function resetTrack(track: HandTrack): void {
    track.has = false;
    track.present = false;
    track.seenAtMs = 0;
    track.snapshotFrameId = -1;
    track.snapshotSessionId = -1;
    track.fromMs = 0;
    track.toMs = 0;
    track.visible.fill(0);
}

export function isTipTravelAllowed(
    from: Vec2,
    to: Vec2,
    dtMs: number,
    maxPxPerMs: number = MAX_TIP_TRAVEL_PX_PER_MS,
): boolean {
    if (!(dtMs > 0) || dtMs > MAX_INTERPOLATION_GAP_MS) {
        return false;
    }
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    return distance <= maxPxPerMs * dtMs;
}

export function interpolateTip(
    from: number,
    to: number,
    fromMs: number,
    toMs: number,
    nowMs: number,
): number {
    if (!(toMs > fromMs)) {
        return to;
    }
    const t = clamp((nowMs - fromMs) / (toMs - fromMs), 0, 1);
    return from + (to - from) * t;
}

export function interpolationDelayMs(fromMs: number, toMs: number): number {
    if (!(toMs > fromMs)) {
        return 0;
    }
    return Math.min(toMs - fromMs, MAX_INTERPOLATION_DELAY_MS);
}

export function shapeGradientKey(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    pathIds: readonly PathId[],
    palette: readonly string[],
): string {
    return [
        Math.round(minX),
        Math.round(minY),
        Math.round(maxX),
        Math.round(maxY),
        pathIds.join(''),
        palette.join(','),
    ].join('|');
}

export function sweepGradientKey(
    sweepX: number,
    sweepY: number,
    band: number,
    areaRatio: number,
    pathIds: readonly PathId[],
    palette: readonly string[],
): string {
    return [
        Math.round(sweepX / 4),
        Math.round(sweepY / 4),
        Math.round(band),
        areaRatio.toFixed(3),
        pathIds.join(''),
        palette.join(','),
    ].join('|');
}

function traceWave(
    context: CanvasRenderingContext2D,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    amplitude: number,
    cycles: number,
    phase: number,
): void {
    const dx = bx - ax;
    const dy = by - ay;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length < WAVE_MIN_LENGTH_PX) {
        return;
    }
    const nx = -dy / length;
    const ny = dx / length;
    const steps = clamp(
        Math.ceil(length / WAVE_STEP_PX),
        WAVE_MIN_STEPS,
        WAVE_MAX_STEPS,
    );
    context.beginPath();
    for (let step = 0; step <= steps; step += 1) {
        const t = step / steps;
        const envelope = Math.sin(Math.PI * t);
        const offset =
            Math.sin(t * Math.PI * 2 * cycles + phase) * amplitude * envelope;
        const x = ax + dx * t + nx * offset;
        const y = ay + dy * t + ny * offset;
        if (step === 0) {
            context.moveTo(x, y);
        } else {
            context.lineTo(x, y);
        }
    }
    context.stroke();
}

function buildPolygonPath(points: readonly Vec2[]): Path2D {
    const path = new Path2D();
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index];
        if (point === undefined) {
            continue;
        }
        if (index === 0) {
            path.moveTo(point.x, point.y);
        } else {
            path.lineTo(point.x, point.y);
        }
    }
    path.closePath();
    return path;
}

export const createLinesRenderer: CreateLinesRenderer = (deps) => {
    const canvas = deps.canvas;
    let ctx: CanvasRenderingContext2D | null = canvas.getContext('2d');
    let cssWidth = 0;
    let cssHeight = 0;
    let dprValue = 1;

    const left = makeTrack();
    const right = makeTrack();

    const coreSegments = new Float32Array(CORE_CAPACITY * 4);
    let coreCount = 0;

    const bridgeX = new Float32Array(PATH_IDS.length);
    const bridgeY = new Float32Array(PATH_IDS.length);
    const bridgeIndex = new Int32Array(PATH_IDS.length);

    let fillCacheKey = '';
    let fillCache: CanvasGradient | null = null;
    let sweepCacheKey = '';
    let sweepCache: CanvasGradient | null = null;

    function pushCore(ax: number, ay: number, bx: number, by: number): void {
        if (coreCount >= CORE_CAPACITY) {
            return;
        }
        const offset = coreCount * 4;
        coreSegments[offset] = ax;
        coreSegments[offset + 1] = ay;
        coreSegments[offset + 2] = bx;
        coreSegments[offset + 3] = by;
        coreCount += 1;
    }

    function drawCoreSegments(
        context: CanvasRenderingContext2D,
        width: number,
        alpha: number,
    ): void {
        if (coreCount === 0 || alpha <= 0.004) {
            coreCount = 0;
            return;
        }
        context.globalAlpha = alpha;
        context.strokeStyle = '#ffffff';
        context.lineWidth = Math.max(0.5, width);
        context.shadowBlur = 0;
        context.beginPath();
        for (let index = 0; index < coreCount; index += 1) {
            const offset = index * 4;
            context.moveTo(coreSegments[offset], coreSegments[offset + 1]);
            context.lineTo(coreSegments[offset + 2], coreSegments[offset + 3]);
        }
        context.stroke();
        coreCount = 0;
    }

    function syncViewport(viewport: SessionViewport): void {
        const context = ctx;
        if (context === null) {
            return;
        }
        const dpr = clamp(viewport.dpr, 1, RENDER_LIMITS.maxDpr);
        const pixelWidth = Math.max(1, Math.round(viewport.width * dpr));
        const pixelHeight = Math.max(1, Math.round(viewport.height * dpr));
        if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
            canvas.width = pixelWidth;
            canvas.height = pixelHeight;
        }
        if (cssWidth !== viewport.width || cssHeight !== viewport.height) {
            canvas.style.width = `${viewport.width}px`;
            canvas.style.height = `${viewport.height}px`;
            cssWidth = viewport.width;
            cssHeight = viewport.height;
        }
        dprValue = dpr;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function interpolateTrack(track: HandTrack, nowMs: number): void {
        if (!track.has) {
            return;
        }
        const renderMs =
            nowMs - interpolationDelayMs(track.fromMs, track.toMs);
        for (let index = 0; index < TIP_COUNT; index += 1) {
            track.x[index] = interpolateTip(
                track.fromX[index],
                track.toX[index],
                track.fromMs,
                track.toMs,
                renderMs,
            );
            track.y[index] = interpolateTip(
                track.fromY[index],
                track.toY[index],
                track.fromMs,
                track.toMs,
                renderMs,
            );
        }
    }

    function updateTrack(
        hand: HandObservation | null,
        track: HandTrack,
        snapshot: RenderFrame['snapshot'],
        viewport: SessionViewport,
        nowMs: number,
    ): void {
        const drawable =
            hand !== null && hand.status !== 'lost' && hand.fingertips.length >= TIP_COUNT;
        if (!drawable || snapshot === null) {
            track.present = false;
            freezeInterpolation(track);
            if (nowMs - track.seenAtMs > TIMING.handFadeMs) {
                track.has = false;
            }
            interpolateTrack(track, nowMs);
            return;
        }

        const sessionChanged = track.snapshotSessionId !== snapshot.sessionId;
        const viewportChanged =
            track.viewportWidth !== viewport.width ||
            track.viewportHeight !== viewport.height ||
            track.videoWidth !== viewport.video.width ||
            track.videoHeight !== viewport.video.height ||
            track.cropScale !== viewport.crop.scale ||
            track.cropOffsetX !== viewport.crop.offsetX ||
            track.cropOffsetY !== viewport.crop.offsetY ||
            track.mirror !== viewport.mirror;
        const newSnapshot = track.snapshotFrameId !== snapshot.frameId;
        const canInterpolate =
            track.has &&
            newSnapshot &&
            !sessionChanged &&
            !viewportChanged &&
            track.present &&
            track.toMs > 0 &&
            snapshot.timestampMs > track.toMs;
        const fromMs = canInterpolate ? track.toMs : snapshot.timestampMs;
        const toMs = snapshot.timestampMs;
        const travelMs = toMs - fromMs;

        if (newSnapshot || !track.has || sessionChanged || viewportChanged) {
            for (let index = 0; index < TIP_COUNT; index += 1) {
                const tip = hand.fingertips[index];
                if (tip === undefined) {
                    continue;
                }
                const nextX = tip.screen.x;
                const nextY = tip.screen.y;
                const allowInterpolation =
                    canInterpolate &&
                    isTipTravelAllowed(
                        { x: track.toX[index], y: track.toY[index] },
                        { x: nextX, y: nextY },
                        travelMs,
                    );
                if (allowInterpolation) {
                    track.fromX[index] = track.toX[index];
                    track.fromY[index] = track.toY[index];
                } else {
                    track.fromX[index] = nextX;
                    track.fromY[index] = nextY;
                }
                track.toX[index] = nextX;
                track.toY[index] = nextY;
            }
            track.fromMs = fromMs;
            track.toMs = toMs;
            track.snapshotFrameId = snapshot.frameId;
            track.snapshotSessionId = snapshot.sessionId;
            track.viewportWidth = viewport.width;
            track.viewportHeight = viewport.height;
            track.videoWidth = viewport.video.width;
            track.videoHeight = viewport.video.height;
            track.cropScale = viewport.crop.scale;
            track.cropOffsetX = viewport.crop.offsetX;
            track.cropOffsetY = viewport.crop.offsetY;
            track.mirror = viewport.mirror;
        }

        const visibleHand = hand.status === 'present' && hand.isFresh;
        for (let index = 0; index < TIP_COUNT; index += 1) {
            const tip = hand.fingertips[index];
            if (tip === undefined) {
                continue;
            }
            track.visible[index] = tip.visible ? 1 : 0;
        }

        track.has = true;
        track.present = visibleHand;
        track.seenAtMs = hand.lastSeenAtMs;
        interpolateTrack(track, nowMs);
    }

    function alphaFor(track: HandTrack, nowMs: number): number {
        if (!track.has) {
            return 0;
        }
        if (track.present) {
            return 1;
        }
        const age = nowMs - track.seenAtMs;
        if (age >= TIMING.handFadeMs) {
            return 0;
        }
        return clamp(1 - age / TIMING.handFadeMs, 0, 1);
    }

    function drawOrbit(
        context: CanvasRenderingContext2D,
        samples: readonly ProjectedOrbitSample[],
        orbitIndex: number,
        color: string,
        alpha: number,
        width: number,
        glowPx: number,
    ): void {
        context.globalAlpha = alpha;
        context.strokeStyle = color;
        context.lineWidth = Math.max(0.5, width);
        context.shadowColor = color;
        context.shadowBlur = glowPx;
        context.beginPath();
        let started = false;
        for (let index = 0; index < samples.length; index += 1) {
            const sample = samples[index];
            if (sample === undefined || sample.orbitIndex !== orbitIndex) {
                continue;
            }
            if (started) {
                context.lineTo(sample.point.x, sample.point.y);
            } else {
                context.moveTo(sample.point.x, sample.point.y);
                started = true;
            }
        }
        if (started) {
            context.stroke();
        }
        context.shadowBlur = 0;
    }

    function drawGlowLine(
        context: CanvasRenderingContext2D,
        ax: number,
        ay: number,
        bx: number,
        by: number,
        color: string,
        width: number,
        glowPx: number,
        alpha: number,
    ): void {
        context.globalAlpha = alpha * 0.92;
        context.strokeStyle = color;
        context.lineWidth = width;
        context.shadowColor = color;
        context.shadowBlur = glowPx;
        context.beginPath();
        context.moveTo(ax, ay);
        context.lineTo(bx, by);
        context.stroke();
        context.shadowBlur = 0;
    }

    function drawPulse(
        context: CanvasRenderingContext2D,
        ax: number,
        ay: number,
        bx: number,
        by: number,
        color: string,
        width: number,
        glowPx: number,
        alpha: number,
        nowMs: number,
    ): void {
        const dx = bx - ax;
        const dy = by - ay;
        const length = Math.sqrt(dx * dx + dy * dy);
        if (length < PULSE_MIN_LENGTH_PX || alpha <= 0.04) {
            return;
        }
        const cycle = (nowMs / 1000) * LINE_SPEC.pulseCyclesPerSecond;
        const t = cycle - Math.floor(cycle);
        const leftFirst = ax <= bx;
        const startX = leftFirst ? ax : bx;
        const startY = leftFirst ? ay : by;
        const endX = leftFirst ? bx : ax;
        const endY = leftFirst ? by : ay;
        const px = startX + (endX - startX) * t;
        const py = startY + (endY - startY) * t;

        context.globalAlpha = Math.min(1, alpha + 0.2);
        context.fillStyle = color;
        context.shadowColor = color;
        context.shadowBlur = glowPx * 0.9;
        context.beginPath();
        context.arc(px, py, Math.max(1.1, width * 0.85), 0, Math.PI * 2);
        context.fill();

        context.shadowBlur = 0;
        context.fillStyle = '#ffffff';
        context.beginPath();
        context.arc(px, py, Math.max(0.7, width * 0.32), 0, Math.PI * 2);
        context.fill();
    }

    function drawSparks(
        context: CanvasRenderingContext2D,
        ax: number,
        ay: number,
        bx: number,
        by: number,
        alpha: number,
        nowMs: number,
        seed: number,
    ): void {
        const dx = bx - ax;
        const dy = by - ay;
        const length = Math.sqrt(dx * dx + dy * dy);
        if (length < SPARK_MIN_LENGTH_PX || alpha <= 0.04) {
            return;
        }
        const nx = -dy / length;
        const ny = dx / length;
        const seconds = nowMs / 1000;
        context.shadowBlur = 0;
        for (let index = 0; index < 3; index += 1) {
            const raw = seconds * 0.28 + seed * 0.37 + index * 0.33;
            const t = raw - Math.floor(raw);
            const jitter = Math.sin(seconds * 3.1 + index * 2.4 + seed) * 3.2;
            const x = ax + dx * t + nx * jitter;
            const y = ay + dy * t + ny * jitter;
            context.globalAlpha = alpha * (0.35 + 0.4 * Math.sin(Math.PI * t));
            context.fillStyle = '#ffffff';
            context.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
        }
    }

    function drawResonance(
        context: CanvasRenderingContext2D,
        frame: RenderFrame,
        alpha: number,
        glowBase: number,
        nowMs: number,
    ): void {
        const resonance = frame.interaction.resonance;
        if (!resonance.active || alpha <= 0.01) {
            return;
        }
        const strength = clamp(resonance.strength, 0, 1);
        const boost = 1 + strength * 1.4;
        const seconds = nowMs / 1000;
        let bridgeCount = 0;
        for (const index of resonance.pathIndices) {
            const ax = left.x[index];
            const ay = left.y[index];
            const bx = right.x[index];
            const by = right.y[index];
            if (left.visible[index] !== 1 || right.visible[index] !== 1) {
                continue;
            }
            const color = frame.visual.palette[index] ?? '#ffffff';
            const width = Math.max(0.6, frame.visual.lineWidthPx * 0.75);
            context.globalAlpha = alpha * (0.45 + 0.4 * strength);
            context.strokeStyle = color;
            context.lineWidth = width;
            context.shadowColor = color;
            context.shadowBlur = glowBase * boost;
            traceWave(
                context,
                ax,
                ay,
                bx,
                by,
                2.5 + strength * 5,
                3,
                seconds * 2.4 + index,
            );

            const mx = (ax + bx) / 2;
            const my = (ay + by) / 2;
            const dx = bx - ax;
            const dy = by - ay;
            const length = Math.max(0.001, Math.sqrt(dx * dx + dy * dy));
            const nx = -dy / length;
            const ny = dx / length;
            const flash = 0.35 + 0.5 * Math.abs(Math.sin(seconds * 4 + index));
            context.globalAlpha = alpha * (0.3 + 0.6 * strength) * flash;
            context.strokeStyle = '#ffffff';
            context.lineWidth = 1;
            context.shadowBlur = 0;
            const half = 3 + strength * 4;
            context.beginPath();
            context.moveTo(mx - nx * half, my - ny * half);
            context.lineTo(mx + nx * half, my + ny * half);
            context.stroke();

            if (bridgeCount < PATH_IDS.length) {
                bridgeX[bridgeCount] = mx;
                bridgeY[bridgeCount] = my;
                bridgeIndex[bridgeCount] = index;
                bridgeCount += 1;
            }
        }

        if (bridgeCount >= 2) {
            context.strokeStyle = '#ffffff';
            context.shadowColor = '#ffffff';
            context.shadowBlur = glowBase * 0.6 * strength;
            context.lineWidth = 1;
            for (let bridge = 0; bridge + 1 < bridgeCount; bridge += 1) {
                const flicker =
                    0.4 +
                    0.5 *
                        Math.abs(
                            Math.sin(
                                seconds * 5 + bridgeIndex[bridge] * 1.3,
                            ),
                        );
                context.globalAlpha = alpha * (0.25 + 0.55 * strength) * flicker;
                context.beginPath();
                context.moveTo(bridgeX[bridge], bridgeY[bridge]);
                context.lineTo(bridgeX[bridge + 1], bridgeY[bridge + 1]);
                context.stroke();
            }
        }
        context.shadowBlur = 0;
    }

    function drawRails(
        context: CanvasRenderingContext2D,
        track: HandTrack,
        palette: readonly string[],
        alpha: number,
        widthPx: number,
        glowPx: number,
    ): void {
        if (!track.has || alpha <= 0.01) {
            return;
        }
        for (let index = 0; index + 1 < TIP_COUNT; index += 1) {
            if (track.visible[index] !== 1 || track.visible[index + 1] !== 1) {
                continue;
            }
            const color = palette[index] ?? '#ffffff';
            context.globalAlpha = alpha * 0.42;
            context.strokeStyle = color;
            context.lineWidth = Math.max(0.5, widthPx * 0.55);
            context.shadowColor = color;
            context.shadowBlur = glowPx * 0.6;
            context.beginPath();
            context.moveTo(track.x[index], track.y[index]);
            context.lineTo(track.x[index + 1], track.y[index + 1]);
            context.stroke();
        }
        context.shadowBlur = 0;
    }

    function drawSingleHand(
        context: CanvasRenderingContext2D,
        frame: RenderFrame,
        alpha: number,
        glowBase: number,
        nowMs: number,
    ): void {
        const single = frame.interaction.singleHand;
        if (!single.active || alpha <= 0.01) {
            return;
        }
        const complex = frame.visual.fxMode === 'complex';
        const seconds = nowMs / 1000;
        coreCount = 0;
        for (const pair of single.pairs) {
            const ax = pair.a.screen.x;
            const ay = pair.a.screen.y;
            const bx = pair.b.screen.x;
            const by = pair.b.screen.y;
            const mx = (ax + bx) / 2;
            const my = (ay + by) / 2;
            const colorA = frame.visual.palette[PATH_INDEX_BY_ID[pair.a.pathId]];
            const colorB = frame.visual.palette[PATH_INDEX_BY_ID[pair.b.pathId]];
            const width = Math.max(0.5, frame.visual.lineWidthPx);
            const glowPx = glowBase;

            drawGlowLine(context, ax, ay, mx, my, colorA, width, glowPx, alpha * 0.9);
            drawGlowLine(context, mx, my, bx, by, colorB, width, glowPx, alpha * 0.9);
            pushCore(ax, ay, mx, my);
            pushCore(mx, my, bx, by);

            if (complex) {
                context.globalAlpha = alpha * 0.5;
                context.strokeStyle = colorA;
                context.lineWidth = Math.max(0.5, width * 0.6);
                context.shadowColor = colorA;
                context.shadowBlur = glowPx * 0.8;
                traceWave(context, ax, ay, bx, by, 3.4, 4, seconds * 3 + 0.7);
                context.shadowBlur = 0;
                drawSparks(context, ax, ay, bx, by, alpha, nowMs, 0.4);
            }
        }
        drawCoreSegments(
            context,
            Math.max(0.5, frame.visual.lineWidthPx * 0.5),
            alpha * 0.9,
        );
        context.shadowBlur = 0;
    }

    function drawShape(
        context: CanvasRenderingContext2D,
        frame: RenderFrame,
        alpha: number,
        glowBase: number,
        nowMs: number,
    ): void {
        const shape = frame.interaction.shape;
        if (!shape.active || shape.points.length < 3 || alpha <= 0.01) {
            return;
        }
        const complex = frame.visual.fxMode === 'complex';
        const seconds = nowMs / 1000;
        const areaRatio = clamp(shape.areaPx2 / 160000, 0, 1);
        const tiltCos = Math.cos(shape.tiltRad);
        const tiltSin = Math.sin(shape.tiltRad);

        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        for (const point of shape.points) {
            minX = Math.min(minX, point.x);
            minY = Math.min(minY, point.y);
            maxX = Math.max(maxX, point.x);
            maxY = Math.max(maxY, point.y);
        }

        const polygon = buildPolygonPath(shape.points);
        const palette = frame.visual.palette;
        const nextFillKey = shapeGradientKey(
            minX,
            minY,
            maxX,
            maxY,
            shape.pathIds,
            palette,
        );
        if (nextFillKey !== fillCacheKey || fillCache === null) {
            const fill = context.createLinearGradient(minX, minY, maxX, maxY);
            const stops = Math.max(1, shape.pathIds.length - 1);
            for (let index = 0; index < shape.pathIds.length; index += 1) {
                const pathId = shape.pathIds[index];
                if (pathId === undefined) {
                    continue;
                }
                fill.addColorStop(index / stops, palette[PATH_INDEX_BY_ID[pathId]]);
            }
            fillCacheKey = nextFillKey;
            fillCache = fill;
        }

        context.globalAlpha = alpha * (0.12 + areaRatio * 0.1);
        context.fillStyle = fillCache;
        context.shadowBlur = 0;
        context.fill(polygon);

        if (complex) {
            const span = Math.max(maxX - minX, maxY - minY, 1);
            const travel = Math.sin(seconds * 1.35) * span * 0.9;
            const sweepX = shape.centroid.x + tiltCos * travel;
            const sweepY = shape.centroid.y + tiltSin * travel;
            const band = Math.max(12, span * 0.16);
            const nextSweepKey = sweepGradientKey(
                sweepX,
                sweepY,
                band,
                areaRatio,
                shape.pathIds,
                palette,
            );
            if (nextSweepKey !== sweepCacheKey || sweepCache === null) {
                const sweep = context.createLinearGradient(
                    sweepX - tiltCos * band,
                    sweepY - tiltSin * band,
                    sweepX + tiltCos * band,
                    sweepY + tiltSin * band,
                );
                sweep.addColorStop(0, 'rgba(255, 255, 255, 0)');
                sweep.addColorStop(
                    0.5,
                    `rgba(255, 255, 255, ${(0.06 + areaRatio * 0.09).toFixed(3)})`,
                );
                sweep.addColorStop(1, 'rgba(255, 255, 255, 0)');
                sweepCacheKey = nextSweepKey;
                sweepCache = sweep;
            }
            context.save();
            context.clip(polygon);
            context.globalAlpha = alpha;
            context.fillStyle = sweepCache;
            context.fillRect(minX, minY, maxX - minX, maxY - minY);
            context.restore();
        }

        const width = Math.max(0.5, frame.visual.lineWidthPx * 0.85);
        context.globalAlpha = alpha * 0.82;
        for (let index = 0; index < shape.points.length; index += 1) {
            const current = shape.points[index];
            const next = shape.points[(index + 1) % shape.points.length];
            const pathId = shape.pathIds[index];
            if (current === undefined || next === undefined || pathId === undefined) {
                continue;
            }
            const color = palette[PATH_INDEX_BY_ID[pathId]];
            context.strokeStyle = color;
            context.lineWidth = width;
            context.shadowColor = color;
            context.shadowBlur = glowBase * 0.7;
            context.beginPath();
            context.moveTo(current.x, current.y);
            context.lineTo(next.x, next.y);
            context.stroke();
        }
        context.shadowBlur = 0;

        context.globalAlpha = alpha * 0.45;
        context.strokeStyle = '#ffffff';
        context.lineWidth = Math.max(0.5, width * 0.4);
        context.stroke(polygon);

        if (complex) {
            context.globalAlpha = alpha * (0.24 + areaRatio * 0.2);
            for (let index = 0; index < shape.points.length; index += 1) {
                const current = shape.points[index];
                const next = shape.points[(index + 1) % shape.points.length];
                const pathId = shape.pathIds[index];
                if (current === undefined || next === undefined || pathId === undefined) {
                    continue;
                }
                const color = palette[PATH_INDEX_BY_ID[pathId]];
                context.strokeStyle = color;
                context.lineWidth = Math.max(0.5, width * 0.6);
                context.shadowColor = color;
                context.shadowBlur = glowBase;
                traceWave(
                    context,
                    current.x,
                    current.y,
                    next.x,
                    next.y,
                    2.2 + areaRatio * 3,
                    3,
                    seconds * 2.2 + index,
                );
            }
            context.shadowBlur = 0;

            for (let index = 0; index < shape.points.length; index += 1) {
                const point = shape.points[index];
                if (point === undefined) {
                    continue;
                }
                const pulse = 0.5 + 0.5 * Math.sin(seconds * 3 + index * 1.7);
                context.globalAlpha = alpha * (0.2 + 0.35 * pulse);
                context.fillStyle = '#ffffff';
                context.fillRect(point.x - 1, point.y - 1, 2, 2);
            }
        }


        const half = LINE_SPEC.crosshairSizePx / 2;
        context.globalAlpha = alpha;
        context.strokeStyle = '#ffffff';
        context.lineWidth = 1;
        context.beginPath();
        for (const point of shape.points) {
            context.moveTo(point.x - half, point.y);
            context.lineTo(point.x + half, point.y);
            context.moveTo(point.x, point.y - half);
            context.lineTo(point.x, point.y + half);
        }
        context.stroke();
    }

    function drawNodes(
        context: CanvasRenderingContext2D,
        track: HandTrack,
        alpha: number,
        angleRad: number,
    ): void {
        if (!track.has || alpha <= 0.01) {
            return;
        }
        const half = LINE_SPEC.crosshairSizePx / 2;
        const cos = Math.cos(angleRad);
        const sin = Math.sin(angleRad);

        context.globalAlpha = alpha;
        context.strokeStyle = '#ffffff';
        context.lineWidth = 1;
        context.shadowBlur = 0;
        context.beginPath();
        for (let index = 0; index < TIP_COUNT; index += 1) {
            if (track.visible[index] !== 1) {
                continue;
            }
            const x = track.x[index];
            const y = track.y[index];
            context.moveTo(x - half * cos, y - half * sin);
            context.lineTo(x + half * cos, y + half * sin);
            context.moveTo(x + half * sin, y - half * cos);
            context.lineTo(x - half * sin, y + half * cos);
        }
        context.stroke();

        context.fillStyle = '#ffffff';
        for (let index = 0; index < TIP_COUNT; index += 1) {
            if (track.visible[index] !== 1) {
                continue;
            }
            context.fillRect(track.x[index] - 0.5, track.y[index] - 0.5, 1, 1);
        }
    }

    function resize(viewport: SessionViewport): void {
        syncViewport(viewport);
    }

    function render(frame: RenderFrame): void {
        const context = ctx;
        if (context === null) {
            return;
        }
        const viewport = frame.viewport;
        syncViewport(viewport);
        context.clearRect(0, 0, viewport.width, viewport.height);
        coreCount = 0;

        const nowMs = frame.clock.timeMs;
        updateTrack(getHand(frame.snapshot, 'left'), left, frame.snapshot, viewport, nowMs);
        updateTrack(getHand(frame.snapshot, 'right'), right, frame.snapshot, viewport, nowMs);

        const leftAlpha = alphaFor(left, nowMs);
        const rightAlpha = alphaFor(right, nowMs);
        const pairAlpha = Math.min(leftAlpha, rightAlpha);

        const morph = smoothstep(clamp(frame.gesture.progress, 0, 1));
        const center = frame.atom.metrics.center;
        const samples = frame.atom.samples;
        const hasOrbits = frame.atom.samplesPerOrbit > 0 && samples.length > 0;
        const complex = frame.visual.fxMode === 'complex';
        const seconds = nowMs / 1000;

        const viewportMin = Math.min(viewport.width, viewport.height);
        const proximitySpan = Math.max(1, viewportMin * 0.35);
        const glowBase =
            LINE_SPEC.glowRadiusPx * (clamp(frame.visual.glowPercent, 0, 100) / 100);
        const angleRad =
            ((nowMs / 1000) * LINE_SPEC.crosshairDegPerSecond * Math.PI) / 180;

        const canDrawLines = left.has && right.has && pairAlpha > 0.004;

        let coreBrightnessTotal = 0;
        let coreBrightnessCount = 0;
        if (canDrawLines) {
            for (let index = 0; index < PATH_IDS.length; index += 1) {
                if (left.visible[index] !== 1 || right.visible[index] !== 1) {
                    continue;
                }
                const color = frame.visual.palette[index] ?? '#ffffff';
                const ax0 = left.x[index];
                const ay0 = left.y[index];
                const bx0 = right.x[index];
                const by0 = right.y[index];
                const dx = bx0 - ax0;
                const dy = by0 - ay0;
                const distance = Math.sqrt(dx * dx + dy * dy);

                const proximity = clamp(1 - distance / proximitySpan, 0, 1);
                const thickness = 1 + (LINE_SPEC.maxThicknessMultiplier - 1) * proximity;
                const width = Math.max(0.5, frame.visual.lineWidthPx * thickness);
                const glowPx = glowBase * thickness;
                const brightness = 0.72 + 0.28 * proximity;

                const ax = ax0 + (center.x - ax0) * morph;
                const ay = ay0 + (center.y - ay0) * morph;
                const bx = bx0 + (center.x - bx0) * morph;
                const by = by0 + (center.y - by0) * morph;

                if (hasOrbits && morph > 0.01) {
                    drawOrbit(
                        context,
                        samples,
                        index,
                        color,
                        morph * pairAlpha * brightness,
                        Math.max(0.5, width * 0.55),
                        glowPx * 0.55,
                    );
                }

                const lineAlpha = pairAlpha * (1 - morph) * brightness;
                if (lineAlpha > 0.004) {
                    coreBrightnessTotal += brightness;
                    coreBrightnessCount += 1;
                    drawGlowLine(context, ax, ay, bx, by, color, width, glowPx, lineAlpha);
                    pushCore(ax, ay, bx, by);
                    drawPulse(context, ax, ay, bx, by, color, width, glowPx, lineAlpha, nowMs);
                    if (complex) {
                        context.globalAlpha = lineAlpha * 0.42;
                        context.strokeStyle = color;
                        context.lineWidth = Math.max(0.5, width * 0.55);
                        context.shadowColor = color;
                        context.shadowBlur = glowPx * 0.8;
                        traceWave(
                            context,
                            ax,
                            ay,
                            bx,
                            by,
                            2.5 + proximity * 2.5,
                            3,
                            seconds * 2.6 + index,
                        );
                        context.shadowBlur = 0;
                        drawSparks(context, ax, ay, bx, by, lineAlpha, nowMs, index * 0.6);
                    }
                }
            }

            const coreBrightness =
                coreBrightnessCount > 0 ? coreBrightnessTotal / coreBrightnessCount : 1;
            drawCoreSegments(
                context,
                Math.max(0.5, frame.visual.lineWidthPx * 0.5),
                pairAlpha * (1 - morph) * coreBrightness,
            );
            drawResonance(context, frame, pairAlpha * (1 - morph), glowBase, nowMs);
        }

        const single = frame.interaction.singleHand;
        const singleAlpha =
            single.hand === 'left' ? leftAlpha : single.hand === 'right' ? rightAlpha : 0;
        drawSingleHand(context, frame, singleAlpha * (1 - morph), glowBase, nowMs);

        const railAlpha = (1 - morph) * 0.9;
        drawRails(
            context,
            left,
            frame.visual.palette,
            leftAlpha * railAlpha,
            frame.visual.lineWidthPx,
            glowBase,
        );
        drawRails(
            context,
            right,
            frame.visual.palette,
            rightAlpha * railAlpha,
            frame.visual.lineWidthPx,
            glowBase,
        );

        drawShape(context, frame, (1 - morph) * Math.max(leftAlpha, rightAlpha), glowBase, nowMs);

        if (frame.visual.showFingertipNodes) {
            const nodeScale = 1 - morph;
            drawNodes(context, left, leftAlpha * nodeScale, angleRad);
            drawNodes(context, right, rightAlpha * nodeScale, angleRad);
        }

        context.globalAlpha = 1;
        context.shadowBlur = 0;
        context.shadowColor = 'rgba(0, 0, 0, 0)';
    }

    function clear(): void {
        const context = ctx;
        coreCount = 0;
        resetTrack(left);
        resetTrack(right);
        fillCacheKey = '';
        fillCache = null;
        sweepCacheKey = '';
        sweepCache = null;
        if (context === null) {
            return;
        }
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.setTransform(dprValue, 0, 0, dprValue, 0, 0);
        context.globalAlpha = 1;
        context.shadowBlur = 0;
    }

    function dispose(): void {
        const context = ctx;
        if (context !== null) {
            context.setTransform(1, 0, 0, 1, 0, 0);
            context.clearRect(0, 0, canvas.width, canvas.height);
        }
        ctx = null;
        canvas.width = 0;
        canvas.height = 0;
        canvas.style.width = '';
        canvas.style.height = '';
        resetTrack(left);
        resetTrack(right);
        fillCacheKey = '';
        fillCache = null;
        sweepCacheKey = '';
        sweepCache = null;
        coreCount = 0;
        cssWidth = 0;
        cssHeight = 0;
    }

    const renderer: LinesRenderer = { resize, render, clear, dispose };
    return renderer;
};
