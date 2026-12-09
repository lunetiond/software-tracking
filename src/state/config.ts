
import {
    GESTURE_LIMITS,
    PATH_IDS,
    clamp,
    type BuiltinPresetId,
    type ConfigPatch,
    type ConfigState,
    type ConfigStorage,
    type ConfigStore,
    type ConfigStoreDeps,
    type DimMode,
    type FpsTarget,
    type FxMode,
    type GestureConfig,
    type Listener,
    type Palette,
    type PathId,
    type PresetDefinition,
    type PresetId,
    type RangeSpec,
    type Unsubscribe,
    type VisualConfig,
} from '../core/contracts.ts';

export const CONFIG_SCHEMA_VERSION = 1;

export const CONFIG_STORAGE_KEY = 'software-tracker.config.v1';

export const PRESET_ORDER: readonly BuiltinPresetId[] = [
    'cyber-neon',
    'quantum-ice',
    'solar-plasma',
];

export const PRESETS: Readonly<Record<BuiltinPresetId, PresetDefinition>> = {
    'cyber-neon': {
        id: 'cyber-neon',
        label: 'cyber neon',
        palette: ['#ff2a6d', '#05d9e8', '#00ff9f', '#b829ea', '#ffd300'],
    },
    'quantum-ice': {
        id: 'quantum-ice',
        label: 'quantum ice',
        palette: ['#dff6ff', '#80e8ff', '#45bfff', '#7c8cff', '#c4b5fd'],
    },
    'solar-plasma': {
        id: 'solar-plasma',
        label: 'solar plasma',
        palette: ['#ff3b30', '#ff7a18', '#ffb000', '#ffe066', '#ff4f81'],
    },
};

export const CONFIG_RANGES: Readonly<
    Record<'lineWidthPx' | 'glowPercent' | 'atomScale' | 'verticalToleranceDeg', RangeSpec>
> = {
    lineWidthPx: { min: 1, max: 8, step: 0.5 },
    glowPercent: { min: 0, max: 100, step: 1 },
    atomScale: { min: 0.5, max: 2, step: 0.1 },
    verticalToleranceDeg: {
        min: GESTURE_LIMITS.verticalToleranceDegMin,
        max: GESTURE_LIMITS.verticalToleranceDegMax,
        step: 1,
    },
};

export const PERSISTED_FIELDS: {
    readonly visual: readonly string[];
    readonly gesture: readonly string[];
} = {
    visual: [
        'paletteId',
        'palette',
        'lineWidthPx',
        'glowPercent',
        'showFingertipNodes',
        'dimMode',
        'mirror',
        'fpsTarget',
        'fxMode',
    ],
    gesture: ['verticalToleranceDeg', 'atomScale'],
};

export function createDefaultVisualConfig(): VisualConfig {
    return {
        paletteId: 'cyber-neon',
        palette: PRESETS['cyber-neon'].palette,
        lineWidthPx: 2,
        glowPercent: 75,
        showFingertipNodes: true,
        dimMode: 'normal',
        mirror: true,
        fpsTarget: 60,
        fxMode: 'standard',
    };
}

export function createDefaultGestureConfig(): GestureConfig {
    return {
        verticalToleranceDeg: GESTURE_LIMITS.verticalToleranceDegDefault,
        atomScale: 1,
    };
}

export function createDefaultConfigState(): ConfigState {
    return {
        visual: createDefaultVisualConfig(),
        gesture: createDefaultGestureConfig(),
        revision: 0,
    };
}


export function isHexColor(value: unknown): boolean {
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function isBuiltinPresetId(value: unknown): value is BuiltinPresetId {
    return value === 'cyber-neon' || value === 'quantum-ice' || value === 'solar-plasma';
}

export function isPresetId(value: unknown): value is PresetId {
    return value === 'custom' || isBuiltinPresetId(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRecord(source: unknown, key: string): Record<string, unknown> | null {
    if (!isRecord(source)) {
        return null;
    }
    const value = source[key];
    return isRecord(value) ? value : null;
}

function readNumber(
    source: Record<string, unknown> | null,
    key: string,
    range: RangeSpec,
    fallback: number,
): number {
    if (source === null) {
        return fallback;
    }
    const raw = source[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return fallback;
    }
    return snapToStep(raw, range);
}

function readBoolean(
    source: Record<string, unknown> | null,
    key: string,
    fallback: boolean,
): boolean {
    if (source === null) {
        return fallback;
    }
    const raw = source[key];
    return typeof raw === 'boolean' ? raw : fallback;
}

function snapToStep(value: number, range: RangeSpec): number {
    const bounded = clamp(value, range.min, range.max);
    if (!(range.step > 0)) {
        return bounded;
    }
    const steps = Math.round((bounded - range.min) / range.step);
    const snapped = clamp(range.min + steps * range.step, range.min, range.max);
    return Math.round(snapped * 1e6) / 1e6;
}

function hasValidPaletteLength(value: unknown): value is readonly unknown[] {
    return Array.isArray(value) && value.length === PATH_IDS.length;
}

function readPalette(value: unknown): Palette | null {
    if (!hasValidPaletteLength(value)) {
        return null;
    }
    const hexes: string[] = [];
    for (const entry of value) {
        if (!isHexColor(entry)) {
            return null;
        }
        hexes.push((entry as string).toLowerCase());
    }
    const [a, b, c, d, e] = hexes;
    return [a, b, c, d, e];
}


export function sanitizeConfigState(raw: unknown): ConfigState {
    const defaults = createDefaultConfigState();
    if (!isRecord(raw)) {
        return defaults;
    }

    const visualRaw = readRecord(raw, 'visual');
    const gestureRaw = readRecord(raw, 'gesture');

    let paletteId: PresetId;
    let palette: Palette;
    const requestedPresetId = visualRaw === null ? undefined : visualRaw['paletteId'];
    const customPalette = visualRaw === null ? null : readPalette(visualRaw['palette']);
    if (isBuiltinPresetId(requestedPresetId)) {
        paletteId = requestedPresetId;
        palette = PRESETS[requestedPresetId].palette;
    } else if (requestedPresetId === 'custom' && customPalette !== null) {
        paletteId = 'custom';
        palette = customPalette;
    } else {
        paletteId = 'cyber-neon';
        palette = PRESETS['cyber-neon'].palette;
    }

    const dimMode: DimMode = visualRaw !== null && visualRaw['dimMode'] === 'dim50'
        ? 'dim50'
        : defaults.visual.dimMode;
    const fpsTarget: FpsTarget = visualRaw !== null && visualRaw['fpsTarget'] === 30
        ? 30
        : defaults.visual.fpsTarget;
    const fxMode: FxMode = visualRaw !== null && visualRaw['fxMode'] === 'complex'
        ? 'complex'
        : defaults.visual.fxMode;

    const visual: VisualConfig = {
        paletteId,
        palette,
        lineWidthPx: readNumber(
            visualRaw,
            'lineWidthPx',
            CONFIG_RANGES.lineWidthPx,
            defaults.visual.lineWidthPx,
        ),
        glowPercent: readNumber(
            visualRaw,
            'glowPercent',
            CONFIG_RANGES.glowPercent,
            defaults.visual.glowPercent,
        ),
        showFingertipNodes: readBoolean(
            visualRaw,
            'showFingertipNodes',
            defaults.visual.showFingertipNodes,
        ),
        dimMode,
        mirror: readBoolean(visualRaw, 'mirror', defaults.visual.mirror),
        fpsTarget,
        fxMode,
    };

    const gesture: GestureConfig = {
        verticalToleranceDeg: readNumber(
            gestureRaw,
            'verticalToleranceDeg',
            CONFIG_RANGES.verticalToleranceDeg,
            defaults.gesture.verticalToleranceDeg,
        ),
        atomScale: readNumber(gestureRaw, 'atomScale', CONFIG_RANGES.atomScale, defaults.gesture.atomScale),
    };

    return { visual, gesture, revision: 0 };
}


export function toPersistedPayload(state: ConfigState): unknown {
    const safe = sanitizeConfigState(state);
    return {
        schema: CONFIG_SCHEMA_VERSION,
        visual: {
            paletteId: safe.visual.paletteId,
            palette: [...safe.visual.palette],
            lineWidthPx: safe.visual.lineWidthPx,
            glowPercent: safe.visual.glowPercent,
            showFingertipNodes: safe.visual.showFingertipNodes,
            dimMode: safe.visual.dimMode,
            mirror: safe.visual.mirror,
            fpsTarget: safe.visual.fpsTarget,
            fxMode: safe.visual.fxMode,
        },
        gesture: {
            verticalToleranceDeg: safe.gesture.verticalToleranceDeg,
            atomScale: safe.gesture.atomScale,
        },
    };
}

function isConfigStorage(value: unknown): value is ConfigStorage {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as { getItem?: unknown; setItem?: unknown; removeItem?: unknown };
    return (
        typeof candidate.getItem === 'function' &&
        typeof candidate.setItem === 'function' &&
        typeof candidate.removeItem === 'function'
    );
}

export function resolveStorage(): ConfigStorage | null {
    try {
        const candidate = (globalThis as { localStorage?: unknown }).localStorage;
        return isConfigStorage(candidate) ? candidate : null;
    } catch {
        return null;
    }
}

export function readPersistedConfig(storage: ConfigStorage | null): ConfigState {
    if (storage === null) {
        return createDefaultConfigState();
    }
    try {
        const raw = storage.getItem(CONFIG_STORAGE_KEY);
        if (raw === null || raw === '') {
            return createDefaultConfigState();
        }
        const parsed: unknown = JSON.parse(raw);
        if (!isRecord(parsed) || parsed['schema'] !== CONFIG_SCHEMA_VERSION) {
            return createDefaultConfigState();
        }
        return sanitizeConfigState(parsed);
    } catch {
        return createDefaultConfigState();
    }
}

export function writePersistedConfig(
    storage: ConfigStorage | null,
    state: ConfigState,
): boolean {
    if (storage === null) {
        return false;
    }
    try {
        storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(toPersistedPayload(state)));
        return true;
    } catch {
        return false;
    }
}


export function createConfigStore(deps: ConfigStoreDeps = {}): ConfigStore {
    const storage = deps.storage === undefined ? resolveStorage() : deps.storage;
    let state: ConfigState = deps.initialState === undefined
        ? readPersistedConfig(storage)
        : sanitizeConfigState(deps.initialState);
    const listeners = new Set<Listener<ConfigState>>();

    const commit = (next: ConfigState): ConfigState => {
        state = {
            visual: next.visual,
            gesture: next.gesture,
            revision: state.revision + 1,
        };
        writePersistedConfig(storage, state);
        for (const listener of [...listeners]) {
            try {
                listener(state);
            } catch {
            }
        }
        return state;
    };

    const patch = (value: ConfigPatch): ConfigState => {
        let mergedVisual: VisualConfig = { ...state.visual, ...(value.visual ?? {}) };
        if (value.visual?.palette !== undefined && value.visual.paletteId === undefined) {
            mergedVisual = { ...mergedVisual, paletteId: 'custom' };
        }
        const mergedGesture: GestureConfig = { ...state.gesture, ...(value.gesture ?? {}) };
        return commit(sanitizeConfigState({ visual: mergedVisual, gesture: mergedGesture }));
    };

    const selectPreset = (presetId: BuiltinPresetId): ConfigState => {
        return commit(
            sanitizeConfigState({
                visual: { ...state.visual, paletteId: presetId, palette: PRESETS[presetId].palette },
                gesture: state.gesture,
            }),
        );
    };

    const setPathColor = (pathId: PathId, hex: string): ConfigState => {
        const index = PATH_IDS.indexOf(pathId);
        if (index < 0 || !isHexColor(hex)) {
            return state;
        }
        const palette = [...state.visual.palette];
        palette[index] = hex.toLowerCase();
        const [a, b, c, d, e] = palette;
        return commit({
            visual: { ...state.visual, paletteId: 'custom', palette: [a, b, c, d, e] },
            gesture: state.gesture,
            revision: state.revision,
        });
    };

    const cyclePreset = (): ConfigState => {
        const current = state.visual.paletteId;
        if (!isBuiltinPresetId(current)) {
            return selectPreset('cyber-neon');
        }
        const position = PRESET_ORDER.indexOf(current);
        const nextPreset = PRESET_ORDER[(position + 1) % PRESET_ORDER.length];
        return selectPreset(nextPreset);
    };

    const toggleMirror = (): ConfigState => {
        return commit({
            visual: { ...state.visual, mirror: !state.visual.mirror },
            gesture: state.gesture,
            revision: state.revision,
        });
    };

    const cycleDim = (): ConfigState => {
        const nextDim: DimMode = state.visual.dimMode === 'normal' ? 'dim50' : 'normal';
        return commit({
            visual: { ...state.visual, dimMode: nextDim },
            gesture: state.gesture,
            revision: state.revision,
        });
    };

    const toggleFx = (): ConfigState => {
        const nextFx: FxMode = state.visual.fxMode === 'standard' ? 'complex' : 'standard';
        return commit({
            visual: { ...state.visual, fxMode: nextFx },
            gesture: state.gesture,
            revision: state.revision,
        });
    };

    const reset = (): ConfigState => commit(createDefaultConfigState());

    const subscribe = (listener: Listener<ConfigState>): Unsubscribe => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    };

    const store: ConfigStore = {
        storageKey: CONFIG_STORAGE_KEY,
        getState: () => state,
        subscribe,
        patch,
        selectPreset,
        setPathColor,
        cyclePreset,
        toggleMirror,
        cycleDim,
        toggleFx,
        reset,
    };

    return store;
}
