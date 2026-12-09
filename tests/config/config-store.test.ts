
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
    CONFIG_RANGES,
    CONFIG_SCHEMA_VERSION,
    CONFIG_STORAGE_KEY,
    PERSISTED_FIELDS,
    PRESETS,
    createConfigStore,
    createDefaultConfigState,
    isHexColor,
    readPersistedConfig,
    sanitizeConfigState,
    writePersistedConfig,
} from '../../src/state/config.ts';
import { createFailingStorage, createMemoryStorage } from './storage-mock.ts';

interface CaseExpectation {
    readonly visual?: Readonly<Record<string, unknown>>;
    readonly gesture?: Readonly<Record<string, unknown>>;
}

interface SanitizeCase {
    readonly name: string;
    readonly input: unknown;
    readonly expect: CaseExpectation;
}

interface CasesFile {
    readonly schema: number;
    readonly cases: readonly SanitizeCase[];
}

const casesFile = JSON.parse(
    readFileSync(new URL('./config-cases.json', import.meta.url), 'utf8'),
) as CasesFile;

function fail(message: string): never {
    throw new Error(message);
}

function describeValue(value: unknown): string {
    if (typeof value === 'string') {
        return value;
    }
    return JSON.stringify(value);
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
    if (actual !== expected) {
        fail(`${message} : harap ${describeValue(expected)}, dapat ${describeValue(actual)}`);
    }
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string): void {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        fail(`${message} : harap ${describeValue(expected)}, dapat ${describeValue(actual)}`);
    }
}

function assertRecord(value: unknown, message: string): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        fail(`${message} : bukan record`);
    }
    return value as Record<string, unknown>;
}

test('default konfigurasi sesuai rencana', () => {
    const state = createDefaultConfigState();
    assertEqual(state.visual.paletteId, 'cyber-neon', 'preset default');
    assertDeepEqual(state.visual.palette, PRESETS['cyber-neon'].palette, 'palet default');
    assertEqual(state.visual.palette.length, 5, 'lima warna jalur');
    assertEqual(state.visual.lineWidthPx, 2, 'lebar garis default');
    assertEqual(state.visual.glowPercent, 75, 'glow default');
    assertEqual(state.visual.showFingertipNodes, true, 'simpul ujung jari default');
    assertEqual(state.visual.dimMode, 'normal', 'redup default');
    assertEqual(state.visual.mirror, true, 'mirror default');
    assertEqual(state.visual.fpsTarget, 60, 'target fps default');
    assertEqual(state.visual.fxMode, 'standard', 'fx mode default');
    assertEqual(state.gesture.verticalToleranceDeg, 25, 'toleransi vertikal default');
    assertEqual(state.gesture.atomScale, 1, 'skala atom default');
    assertEqual(state.revision, 0, 'revisi awal');
});

test('rentang kontrol sesuai rencana', () => {
    assertDeepEqual(CONFIG_RANGES.lineWidthPx, { min: 1, max: 8, step: 0.5 }, 'rentang lebar garis');
    assertDeepEqual(CONFIG_RANGES.glowPercent, { min: 0, max: 100, step: 1 }, 'rentang glow');
    assertDeepEqual(CONFIG_RANGES.atomScale, { min: 0.5, max: 2, step: 0.1 }, 'rentang skala atom');
    assertDeepEqual(
        CONFIG_RANGES.verticalToleranceDeg,
        { min: 10, max: 45, step: 1 },
        'rentang toleransi vertikal',
    );
});

test('berkas kasus sanitasi memakai schema yang sama', () => {
    assertEqual(casesFile.schema, CONFIG_SCHEMA_VERSION, 'schema kasus');
    assertEqual(casesFile.cases.length > 0, true, 'kasus tidak kosong');
});

for (const item of casesFile.cases) {
    test(`sanitasi : ${item.name}`, () => {
        const state = sanitizeConfigState(item.input);
        for (const [key, expected] of Object.entries(item.expect.visual ?? {})) {
            assertDeepEqual(assertRecord(state.visual, 'visual')[key], expected, `visual.${key}`);
        }
        for (const [key, expected] of Object.entries(item.expect.gesture ?? {})) {
            assertDeepEqual(assertRecord(state.gesture, 'gesture')[key], expected, `gesture.${key}`);
        }
        assertEqual(state.revision, 0, 'sanitasi selalu memulai revisi dari 0');
    });
}

test('sanitasi idempoten', () => {
    const once = sanitizeConfigState({
        visual: { lineWidthPx: 3.3, paletteId: 'solar-plasma', fpsTarget: 30 },
        gesture: { atomScale: 1.26, verticalToleranceDeg: 44.4 },
    });
    const twice = sanitizeConfigState(once);
    assertDeepEqual(twice, once, 'sanitasi kedua identik');
});

test('validasi hex lowercase', () => {
    assertEqual(isHexColor('#ff2a6d'), true, 'hex sah');
    assertEqual(isHexColor('#FF2A6D'), true, 'hex sah huruf besar');
    assertEqual(isHexColor('ff2a6d'), false, 'tanpa tanda pagar ditolak');
    assertEqual(isHexColor('#ff2a6'), false, 'panjang salah ditolak');
    assertEqual(isHexColor(42), false, 'bukan string ditolak');
});

test('siklus preset berputar lalu custom kembali ke cyber neon', () => {
    const store = createConfigStore({ storage: null });
    assertEqual(store.cyclePreset().visual.paletteId, 'quantum-ice', 'neon ke quantum ice');
    assertEqual(store.cyclePreset().visual.paletteId, 'solar-plasma', 'quantum ice ke solar plasma');
    assertEqual(store.cyclePreset().visual.paletteId, 'cyber-neon', 'solar plasma ke cyber neon');

    store.setPathColor('a', '#010203');
    assertEqual(store.getState().visual.paletteId, 'custom', 'edit warna menjadi custom');
    assertEqual(store.cyclePreset().visual.paletteId, 'cyber-neon', 'custom kembali ke cyber neon');
});

test('edit warna jalur memperbarui palet dan mengabaikan hex tidak sah', () => {
    const store = createConfigStore({ storage: null });
    const next = store.setPathColor('c', '#AABBCC');
    assertEqual(next.visual.paletteId, 'custom', 'preset menjadi custom');
    assertEqual(next.visual.palette[2], '#aabbcc', 'jalur c menjadi lowercase');

    const ignored = store.setPathColor('c', 'not-a-color');
    assertEqual(ignored.visual.palette[2], '#aabbcc', 'hex tidak sah diabaikan');
    assertEqual(ignored.revision, next.revision, 'revisi tidak berubah saat diabaikan');
});

test('sakelar fx kompleks berganti dan ikut tersimpan', () => {
    const storage = createMemoryStorage();
    const store = createConfigStore({ storage });
    assertEqual(store.toggleFx().visual.fxMode, 'complex', 'fx menjadi kompleks');
    assertEqual(
        createConfigStore({ storage }).getState().visual.fxMode,
        'complex',
        'fx kompleks tersimpan',
    );
    assertEqual(store.toggleFx().visual.fxMode, 'standard', 'fx kembali standar');
});

test('persistence hanya menyimpan preferensi visual dan gestur', () => {
    const storage = createMemoryStorage();
    const store = createConfigStore({ storage });
    store.patch({ visual: { lineWidthPx: 4, showFingertipNodes: false }, gesture: { atomScale: 1.5 } });

    const raw = storage.getItem(CONFIG_STORAGE_KEY);
    if (raw === null) {
        fail('store tidak menulis ke storage');
    }
    const payload = assertRecord(JSON.parse(raw), 'payload');
    assertEqual(payload['schema'], CONFIG_SCHEMA_VERSION, 'schema payload');

    const visual = assertRecord(payload['visual'], 'payload.visual');
    assertDeepEqual(
        Object.keys(visual).sort(),
        PERSISTED_FIELDS.visual.slice().sort(),
        'allowlist visual',
    );
    const gesture = assertRecord(payload['gesture'], 'payload.gesture');
    assertDeepEqual(
        Object.keys(gesture).sort(),
        PERSISTED_FIELDS.gesture.slice().sort(),
        'allowlist gestur',
    );

    assertEqual(raw.includes('camera'), false, 'kamera tidak disimpan');
    assertEqual(raw.includes('drawer'), false, 'drawer tidak disimpan');
    assertEqual(raw.includes('hudHidden'), false, 'hud tidak disimpan');
    assertEqual(raw.includes('landmark'), false, 'landmark tidak disimpan');
});

test('store baru membaca kembali nilai tersimpan', () => {
    const storage = createMemoryStorage();
    const first = createConfigStore({ storage });
    first.patch({
        visual: { lineWidthPx: 6.5, mirror: false, paletteId: 'quantum-ice', fpsTarget: 30 },
        gesture: { verticalToleranceDeg: 33, atomScale: 1.7 },
    });

    const second = createConfigStore({ storage });
    const state = second.getState();
    assertEqual(state.visual.lineWidthPx, 6.5, 'lebar garis terbaca');
    assertEqual(state.visual.mirror, false, 'mirror terbaca');
    assertEqual(state.visual.paletteId, 'quantum-ice', 'preset terbaca');
    assertEqual(state.visual.fpsTarget, 30, 'target fps terbaca');
    assertEqual(state.gesture.verticalToleranceDeg, 33, 'toleransi terbaca');
    assertEqual(state.gesture.atomScale, 1.7, 'skala atom terbaca');
    assertEqual(state.revision, 0, 'revisi store baru dimulai 0');
});

test('schema persistence berbeda memakai default', () => {
    const storage = createMemoryStorage({
        [CONFIG_STORAGE_KEY]: JSON.stringify({ schema: 2, visual: { lineWidthPx: 7 } }),
    });
    const store = createConfigStore({ storage });
    assertEqual(store.getState().visual.lineWidthPx, 2, 'schema lain tidak dipakai');
});

test('kegagalan storage tidak melempar', () => {
    const storage = createFailingStorage();
    const store = createConfigStore({ storage });
    const next = store.patch({ visual: { lineWidthPx: 5 } });
    assertEqual(next.visual.lineWidthPx, 5, 'perubahan tetap berlaku');
    assertEqual(writePersistedConfig(storage, next), false, 'write melaporkan gagal');

    const fallback = readPersistedConfig(storage);
    assertEqual(fallback.visual.lineWidthPx, 2, 'baca gagal memakai default');
});

test('subscribe menerima revisi dan unsubscribe menghentikan', () => {
    const store = createConfigStore({ storage: null });
    const revisions: number[] = [];
    const unsubscribe = store.subscribe((state) => {
        revisions.push(state.revision);
    });

    store.patch({ visual: { glowPercent: 10 } });
    store.toggleMirror();
    unsubscribe();
    store.cycleDim();

    assertDeepEqual(revisions, [1, 2], 'revisi mengalir sampai unsubscribe');
    assertEqual(store.getState().visual.dimMode, 'dim50', 'cycle dim tetap bekerja');
});

test('reset mengembalikan preferensi visual dan gestur', () => {
    const store = createConfigStore({ storage: null });
    store.patch({ visual: { lineWidthPx: 7, mirror: false, dimMode: 'dim50' }, gesture: { atomScale: 2 } });
    const reset = store.reset();

    assertEqual(reset.visual.lineWidthPx, 2, 'lebar garis default');
    assertEqual(reset.visual.mirror, true, 'mirror default');
    assertEqual(reset.visual.dimMode, 'normal', 'redup default');
    assertEqual(reset.gesture.atomScale, 1, 'skala atom default');
    assertEqual(reset.revision > 0, true, 'revisi tetap bertambah');
});
