
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ATOM_SPEC,
    type FrameClock,
    type GestureState,
} from '../../src/core/contracts.ts';
import {
    applyOneEuroVec3,
    applyOneEuroVec3InPlace,
    buildAtomFrame,
    buildClosedShape,
    buildInteractionFrame,
    buildVerticalResonance,
    computeEmaAlpha,
    computePalmCenter,
    computePalmNormalWorld,
    computeVerticalAxisRad,
    countExtendedFingerCandidates,
    createInteractionState,
    createOneEuroVec3State,
    evaluateFingertipVisibility,
    evaluateGesture,
} from '../../src/core/geometry.ts';
import { buildFingertipNodes, shouldSwapSlots } from '../../src/core/tracking.ts';
import {
    interpolateTip,
    interpolationDelayMs,
    isTipTravelAllowed,
    shapeGradientKey,
    sweepGradientKey,
} from '../../src/renderers/lines-2d.ts';
import {
    VIEWPORT,
    makeHand,
    makeProjectedLandmarks,
    makeSnapshot,
    makeValidSnapshot,
    makeWorldLandmarks,
} from './fixtures.ts';

test('computePalmCenter memakai rata-rata 0/5/9/13/17', () => {
    const landmarks = makeProjectedLandmarks({ x: 350, y: 300 });
    const center = computePalmCenter(landmarks);
    assert.equal(center.x, 350);
    assert.equal(center.y, 300);
});

test('computePalmNormalWorld memberi tanda anatomis kanan +x dan kiri -x', () => {
    const right = computePalmNormalWorld(makeWorldLandmarks('right'));
    const left = computePalmNormalWorld(makeWorldLandmarks('left'));
    assert.ok(right.x > 0.99);
    assert.ok(left.x < -0.99);
    assert.ok(Math.abs(right.y) < 1e-6);
    assert.ok(Math.abs(right.z) < 1e-6);
});

test('computeVerticalAxisRad nol untuk telapak tegak', () => {
    assert.ok(Math.abs(computeVerticalAxisRad(makeWorldLandmarks('right'))) < 1e-6);
    assert.ok(Math.abs(computeVerticalAxisRad(makeWorldLandmarks('left'))) < 1e-6);
});

test('computeEmaAlpha mengikuti 1 - exp(-dt/tau)', () => {
    assert.equal(computeEmaAlpha(0), 1);
    assert.equal(computeEmaAlpha(-5), 1);
    assert.ok(Math.abs(computeEmaAlpha(40) - (1 - Math.exp(-1))) < 1e-9);
    assert.ok(computeEmaAlpha(10) < computeEmaAlpha(40));
    assert.ok(computeEmaAlpha(1000) > 0.99);
});

test('evaluateGesture valid untuk dua telapak vertikal yang saling menghadap', () => {
    const snapshot = makeValidSnapshot(0);
    const result = evaluateGesture({
        snapshot,
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    assert.equal(result.valid, true);
    assert.deepEqual(result.reasons, ['none']);
    assert.equal(result.palmDistancePx, 500);
    assert.equal(result.palmCenter.x, 500);
});

test('evaluateGesture melaporkan missing-hand tanpa snapshot', () => {
    const result = evaluateGesture({
        snapshot: null,
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('missing-hand'));
});

test('evaluateGesture melaporkan stale untuk snapshot lama', () => {
    const result = evaluateGesture({
        snapshot: makeValidSnapshot(0),
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 500,
    });
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('stale'));
});

test('evaluateGesture melaporkan distance di luar rentang', () => {
    const snapshot = makeSnapshot(
        makeHand('left', { center: { x: 400, y: 300 } }),
        makeHand('right', { center: { x: 450, y: 300 } }),
    );
    const result = evaluateGesture({
        snapshot,
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('distance'));
});

test('evaluateGesture melaporkan distance di bawah pemicu 38% viewport', () => {
    const snapshot = makeSnapshot(
        makeHand('left', { center: { x: 350, y: 300 } }),
        makeHand('right', { center: { x: 650, y: 300 } }),
    );
    const result = evaluateGesture({
        snapshot,
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('distance'));
});

test('evaluateGesture melaporkan lines-incomplete saat dua ujung jari tertutup', () => {
    const left = makeHand('left', { center: { x: 250, y: 300 } });
    const rightHand = makeHand('right', { center: { x: 750, y: 300 } });
    const right = {
        ...rightHand,
        fingertips: rightHand.fingertips.map((tip, index) =>
            index === 0 || index === 1 ? { ...tip, visible: false } : tip,
        ),
    };
    const result = evaluateGesture({
        snapshot: makeSnapshot(left, right, 0),
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('lines-incomplete'));
});

test('interaksi satu tangan aktif dengan pasangan koneksi dan resonansi padam', () => {
    const snapshot = makeSnapshot(makeHand('left', { center: { x: 400, y: 300 } }), null, 0);
    const result = buildInteractionFrame({ snapshot, state: createInteractionState() });
    assert.equal(result.frame.singleHand.active, true);
    assert.equal(result.frame.singleHand.hand, 'left');
    assert.ok(result.frame.singleHand.pairs.length >= 1);
    assert.equal(result.frame.resonance.active, false);
});

test('kunci polygon ditahan selama tangan masih hidup dan lepas saat tangan hilang', () => {
    const locked = buildInteractionFrame({
        snapshot: makeSnapshot(
            makeHand('left', { center: { x: 450, y: 300 } }),
            makeHand('right', { center: { x: 550, y: 300 } }),
        ),
        state: createInteractionState(),
    });
    assert.equal(locked.frame.shape.active, true);

    const released = buildInteractionFrame({
        snapshot: makeSnapshot(
            makeHand('left', { center: { x: 100, y: 300 } }),
            makeHand('right', { center: { x: 900, y: 300 } }),
        ),
        state: locked.state,
    });
    assert.equal(released.frame.shape.active, false);
    assert.ok(released.state.shape !== null);

    const gone = buildInteractionFrame({
        snapshot: makeSnapshot(null, null),
        state: released.state,
    });
    assert.equal(gone.state.shape, null);
});

test('tangan fading tetap menghidupkan interaksi satu tangan', () => {
    const snapshot = makeSnapshot(
        makeHand('left', { center: { x: 400, y: 300 }, status: 'fading' }),
        null,
        0,
    );
    const result = buildInteractionFrame({ snapshot, state: createInteractionState() });
    assert.equal(result.frame.singleHand.active, true);
});

test('resonansi vertikal dua tangan aktif saat kelima jalur sejajar', () => {
    const left = makeHand('left', { center: { x: 250, y: 300 } });
    const right = makeHand('right', { center: { x: 750, y: 300 } });
    const resonance = buildVerticalResonance(left, right);
    assert.equal(resonance.active, true);
    assert.equal(resonance.pathIndices.length, 5);
    assert.ok(resonance.strength > 0.9);
});

test('bangun ruang tertutup diurutkan terhadap pusat massa', () => {
    const shape = buildClosedShape([
        { key: 'r:a', pathId: 'a', screen: { x: 100, y: 100 } },
        { key: 'r:b', pathId: 'b', screen: { x: 200, y: 100 } },
        { key: 'r:c', pathId: 'c', screen: { x: 200, y: 200 } },
        { key: 'r:d', pathId: 'd', screen: { x: 100, y: 200 } },
    ]);
    assert.ok(shape);
    assert.equal(shape.active, true);
    assert.equal(shape.points.length, 4);
    assert.equal(shape.areaPx2, 10000);
    assert.equal(shape.centroid.x, 150);
    assert.equal(shape.centroid.y, 150);
});

test('evaluateGesture melaporkan facing saat punggung tangan menghadap kamera', () => {
    const rightHand = makeHand('right', { center: { x: 650, y: 300 } });
    const wrongRight = {
        ...rightHand,
        worldLandmarks: makeWorldLandmarks('left'),
        palmFacingCamera: false,
    };
    const snapshot = makeSnapshot(makeHand('left'), wrongRight);
    const result = evaluateGesture({
        snapshot,
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('facing'));
});

test('evaluateGesture melaporkan outside-viewport', () => {
    const snapshot = makeSnapshot(
        makeHand('left', { center: { x: -40, y: 300 } }),
        makeHand('right', { center: { x: 650, y: 300 } }),
    );
    const result = evaluateGesture({
        snapshot,
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    assert.equal(result.valid, false);
    assert.ok(result.reasons.includes('outside-viewport'));
});

test('shouldSwapSlots memakai margin hysteresis sebelum menukar slot', () => {
    const first = { x: 0, y: 0 };
    const second = { x: 100, y: 0 };
    const leftAnchor = { x: 60, y: 0 };
    const rightAnchor = { x: 40, y: 0 };
    assert.equal(
        shouldSwapSlots(first, second, leftAnchor, rightAnchor, 60),
        false,
    );
    assert.equal(
        shouldSwapSlots(first, second, leftAnchor, rightAnchor, 10),
        true,
    );
    assert.equal(shouldSwapSlots(first, second, null, rightAnchor), false);
});

test('buildFingertipNodes memakai koordinat layar landmark yang sudah diproyeksikan', () => {
    const landmarks = makeProjectedLandmarks({ x: 350, y: 300 });
    const fingertips = buildFingertipNodes(landmarks, [true, true, true, true, true], true);
    assert.equal(fingertips.length, 5);
    for (const tip of fingertips) {
        const landmark = landmarks[tip.landmarkIndex];
        assert.ok(landmark);
        assert.deepEqual(tip.screen, { x: landmark.x, y: landmark.y });
        assert.deepEqual(tip.normalized, { x: landmark.nx, y: landmark.ny });
        assert.equal(tip.visible, true);
    }

    const hidden = buildFingertipNodes(landmarks, [true, true, true, true, true], false);
    assert.ok(hidden.every((tip) => tip.visible === false));
});

test('isTipTravelAllowed menolak lompatan melebihi batas dan celah panjang', () => {
    assert.equal(isTipTravelAllowed({ x: 0, y: 0 }, { x: 100, y: 0 }, 20, 8), true);
    assert.equal(isTipTravelAllowed({ x: 0, y: 0 }, { x: 200, y: 0 }, 20, 8), false);
    assert.equal(isTipTravelAllowed({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 8), false);
    assert.equal(isTipTravelAllowed({ x: 0, y: 0 }, { x: 10, y: 0 }, 200, 8), false);
});

test('interpolateTip hanya bergerak di antara dua waktu snapshot', () => {
    assert.equal(interpolateTip(0, 100, 0, 100, -10), 0);
    assert.equal(interpolateTip(0, 100, 0, 100, 50), 50);
    assert.equal(interpolateTip(0, 100, 0, 100, 200), 100);
    assert.equal(interpolateTip(0, 100, 100, 100, 150), 100);
});

test('interpolationDelayMs memakai satu interval snapshot terbatas', () => {
    assert.equal(interpolationDelayMs(100, 100), 0);
    assert.equal(interpolationDelayMs(100, 108), 8);
    assert.equal(interpolationDelayMs(100, 133), 16);
    assert.equal(interpolationDelayMs(100, 300), 16);
});

test('cache gradien polygon stabil selama identitas dan progres sama', () => {
    const paths = ['a', 'b', 'c', 'd'] as const;
    const palette = ['#111111', '#222222', '#333333', '#444444', '#555555'];
    const fillA = shapeGradientKey(0, 0, 100, 100, paths, palette);
    const fillB = shapeGradientKey(0.2, 0.2, 100.2, 100.2, paths, palette);
    const fillC = shapeGradientKey(0, 0, 100, 100, paths, [...palette.slice(0, 4), '#999999']);
    assert.equal(fillA, fillB);
    assert.notEqual(fillA, fillC);

    const sweepA = sweepGradientKey(100, 100, 20, 0.5, paths, palette);
    const sweepB = sweepGradientKey(101, 101, 20, 0.5, paths, palette);
    const sweepC = sweepGradientKey(120, 100, 20, 0.5, paths, palette);
    assert.equal(sweepA, sweepB);
    assert.notEqual(sweepA, sweepC);
});

test('countExtendedFingerCandidates membedakan tangan terbuka dan mengepal', () => {
    const makeHand = (open: boolean) => {
        const points = Array.from({ length: 21 }, (_, index) => ({
            x: 0,
            y: 0,
            z: 0,
            index,
        }));
        points[0] = { index: 0, x: 0, y: -0.2, z: 0 };
        const chains = [
            [1, 2, 3, 4],
            [5, 6, 7, 8],
            [9, 10, 11, 12],
            [13, 14, 15, 16],
            [17, 18, 19, 20],
        ];
        chains.forEach((chain, chainIndex) => {
            const x = (chainIndex - 2) * 0.04;
            points[chain[0] as number] = { index: chain[0] as number, x, y: 0, z: 0 };
            points[chain[1] as number] = { index: chain[1] as number, x, y: 0.1, z: 0 };
            points[chain[2] as number] = { index: chain[2] as number, x, y: 0.15, z: 0 };
            points[chain[3] as number] = {
                index: chain[3] as number,
                x,
                y: open ? 0.2 : 0.02,
                z: 0,
            };
        });
        return points;
    };

    assert.equal(countExtendedFingerCandidates(makeHand(true)), 5);
    assert.equal(countExtendedFingerCandidates(makeHand(false)), 0);
});

test('evaluateFingertipVisibility membedakan jari terbuka, tertekuk, dan mengepal', () => {
    const makeHand = (mode: 'open' | 'bent' | 'closed') => {
        const points = Array.from({ length: 21 }, (_, index) => ({
            x: 0,
            y: 0,
            z: 0,
            index,
        }));
        points[0] = { index: 0, x: 0, y: -0.2, z: 0 };
        const chains = [
            [1, 2, 3, 4],
            [5, 6, 7, 8],
            [9, 10, 11, 12],
            [13, 14, 15, 16],
            [17, 18, 19, 20],
        ];
        chains.forEach((chain, chainIndex) => {
            const x = (chainIndex - 2) * 0.04;
            points[chain[0] as number] = { index: chain[0] as number, x, y: 0, z: 0 };
            points[chain[1] as number] = { index: chain[1] as number, x, y: 0.1, z: 0 };
            points[chain[2] as number] = { index: chain[2] as number, x, y: mode === 'bent' ? 0.1 : 0.15, z: 0 };
            points[chain[3] as number] = {
                index: chain[3] as number,
                x: mode === 'bent' ? x + 0.08 : x,
                y: mode === 'open' ? 0.2 : mode === 'bent' ? 0.1 : 0.02,
                z: 0,
            };
        });
        return points;
    };
    const palmCenterWorld = { x: 0, y: 0.05, z: 0 };

    assert.deepEqual(
        [...evaluateFingertipVisibility(makeHand('open'), palmCenterWorld, true)],
        [true, true, true, true, true],
    );
    assert.deepEqual(
        [...evaluateFingertipVisibility(makeHand('bent'), palmCenterWorld, true)],
        [false, false, false, false, false],
    );
    assert.deepEqual(
        [...evaluateFingertipVisibility(makeHand('closed'), palmCenterWorld, true)],
        [false, false, false, false, false],
    );
});

test('applyOneEuroVec3InPlace setara dengan applyOneEuroVec3', () => {
    let reference = createOneEuroVec3State();
    const inPlace = createOneEuroVec3State();
    const inputs = [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: -4, z: 2 },
        { x: 30, y: -8, z: 6 },
        { x: 15, y: 2, z: -3 },
    ];
    for (const input of inputs) {
        const expected = applyOneEuroVec3(reference, input, 16);
        reference = expected.state;
        const output = { x: 0, y: 0, z: 0 };
        applyOneEuroVec3InPlace(inPlace, input, 16, output);
        assert.deepEqual(output, expected.value);
    }
});

test('buildAtomFrame menghasilkan sampel, elektron, dan radius terbatas', () => {
    const metrics = evaluateGesture({
        snapshot: makeValidSnapshot(0),
        viewport: VIEWPORT,
        verticalToleranceDeg: 25,
        nowMs: 0,
    });
    const gesture: GestureState = {
        phase: 'atom',
        progress: 1,
        valid: true,
        reasons: ['none'],
        armedHeldMs: 250,
        invalidHeldMs: 0,
        metrics,
        updatedAtMs: 0,
    };
    const clock: FrameClock = {
        sessionId: 1,
        frameId: 1,
        timeMs: 0,
        deltaMs: 16,
        elapsedMs: 1000,
        targetFps: 60,
    };
    const atom = buildAtomFrame({ gesture, viewport: VIEWPORT, clock, atomScale: 1 });

    assert.equal(atom.active, true);
    assert.equal(atom.samplesPerOrbit, ATOM_SPEC.orbitSampleCount);
    assert.equal(atom.samples.length, 5 * ATOM_SPEC.orbitSampleCount);
    assert.equal(atom.electrons.length, 5 * ATOM_SPEC.electronsPerOrbit);
    assert.equal(atom.nucleusCount, ATOM_SPEC.nucleusCount);
    assert.ok(atom.metrics.radiusPx >= ATOM_SPEC.minRadiusPx);
    assert.ok(atom.metrics.radiusPx <= ATOM_SPEC.maxRadiusViewportRatio * 600);
    assert.ok(atom.metrics.semiMinorPx < atom.metrics.radiusPx);
    assert.ok(atom.metrics.orbitSpeedRadPerSec >= ATOM_SPEC.electronSpeedFar);
    assert.ok(atom.metrics.orbitSpeedRadPerSec <= ATOM_SPEC.electronSpeedNear);

    const inactive = buildAtomFrame({
        gesture: { ...gesture, phase: 'tracking', progress: 0 },
        viewport: VIEWPORT,
        clock,
        atomScale: 1,
    });
    assert.equal(inactive.active, false);
    assert.equal(inactive.samplesPerOrbit, 0);
    assert.equal(inactive.samples.length, 0);
    assert.equal(inactive.electrons.length, 0);
    assert.equal(inactive.metrics.center.x, 500);
});
