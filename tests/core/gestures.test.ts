
import test from 'node:test';
import assert from 'node:assert/strict';
import { TIMING } from '../../src/core/contracts.ts';
import { createGestureMachine } from '../../src/core/gestures.ts';
import {
    VIEWPORT,
    makeGestureConfig,
    makeSnapshot,
    makeValidSnapshot,
} from './fixtures.ts';

const config = makeGestureConfig();

test('snapshot null mereset keras ke tracking dengan alasan camera-inactive', () => {
    const machine = createGestureMachine();
    const state = machine.update(makeValidSnapshot(0), VIEWPORT, config, 0);
    assert.equal(state.phase, 'arming');

    const reset = machine.update(null, VIEWPORT, config, 100);
    assert.equal(reset.phase, 'tracking');
    assert.equal(reset.progress, 0);
    assert.deepEqual(reset.reasons, ['camera-inactive']);
});

test('valid kontinu melewati arming, morph_in, lalu atom', () => {
    const machine = createGestureMachine();
    let now = 0;
    let state = machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    assert.equal(state.phase, 'arming');
    assert.equal(state.valid, true);
    assert.equal(state.progress, 0);

    for (now = 16; now <= TIMING.armStableMs + 320; now += 16) {
        state = machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    }

    assert.equal(state.phase, 'atom');
    assert.equal(state.progress, 1);
});

test('invalid sebelum arming selesai kembali ke tracking tanpa progress', () => {
    const machine = createGestureMachine();
    machine.update(makeValidSnapshot(0), VIEWPORT, config, 0);
    const state = machine.update(makeSnapshot(null, null, 100), VIEWPORT, config, 100);
    assert.equal(state.phase, 'tracking');
    assert.equal(state.progress, 0);
});

test('invalid melebihi cancelGrace memulai morph_out tanpa loncatan lalu selesai', () => {
    const machine = createGestureMachine();
    let now = 0;
    let state = machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    for (now = 16; now <= 700; now += 16) {
        state = machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    }
    assert.equal(state.phase, 'atom');
    assert.equal(state.progress, 1);

    const progressBefore = state.progress;
    let invalidState = machine.update(makeSnapshot(null, null, now), VIEWPORT, config, now);
    assert.equal(invalidState.phase, 'atom');
    assert.equal(invalidState.progress, progressBefore);

    for (now += 16; now <= 1040; now += 16) {
        invalidState = machine.update(makeSnapshot(null, null, now), VIEWPORT, config, now);
    }
    assert.equal(invalidState.phase, 'morph_out');
    assert.ok(invalidState.progress < progressBefore);
    assert.ok(invalidState.progress > 0.5);

    const revalidated = machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    assert.equal(revalidated.phase, 'morph_out');
    assert.ok(revalidated.progress <= invalidState.progress);

    for (; now <= 1500; now += 16) {
        invalidState = machine.update(makeSnapshot(null, null, now), VIEWPORT, config, now);
    }
    assert.equal(invalidState.phase, 'tracking');
    assert.equal(invalidState.progress, 0);
});

test('lengan harus diulang setelah morph_out selesai', () => {
    const machine = createGestureMachine();
    let now = 0;
    machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    for (now = 16; now <= 160; now += 16) {
        machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    }
    const cancelled = machine.update(makeSnapshot(null, null, now), VIEWPORT, config, now);
    assert.equal(cancelled.phase, 'tracking');

    now += 16;
    const rearmed = machine.update(makeValidSnapshot(now), VIEWPORT, config, now);
    assert.equal(rearmed.phase, 'arming');
    assert.equal(rearmed.progress, 0);
    assert.ok(rearmed.armedHeldMs < TIMING.armStableMs);
});

test('reset() mengembalikan state awal', () => {
    const machine = createGestureMachine();
    machine.update(makeValidSnapshot(0), VIEWPORT, config, 0);
    machine.reset();
    const state = machine.getState();
    assert.equal(state.phase, 'tracking');
    assert.equal(state.progress, 0);
});
