
import {
    PATH_FINGER_NAMES,
    PATH_IDS,
    UI_SPEC,
    type AppCommand,
    type AppState,
    type BuiltinPresetId,
    type CameraErrorCode,
    type CameraStatus,
    type CreateControlPanel,
    type Palette,
    type PathId,
    type RangeSpec,
} from '../core/contracts.ts';
import { CONFIG_RANGES, PRESETS, PRESET_ORDER } from '../state/config.ts';
import iconsSource from '../assets/icons.svg?raw';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FPS_CAPACITY = 48;

const CAMERA_STATUS_LABEL: Readonly<Record<CameraStatus, string>> = {
    off: 'off',
    starting: 'starting',
    ready: 'ready',
    error: 'error',
};

const CAMERA_ERROR_LABEL: Readonly<Record<CameraErrorCode, string>> = {
    permission: 'camera permission denied',
    'not-found': 'no camera device found',
    busy: 'camera is busy',
    constraint: 'camera constraints rejected',
    'model-wasm': 'hand model or wasm failed to load',
    webgl: 'webgl context unavailable',
    unknown: 'unknown camera failure',
};

interface Section {
    readonly section: HTMLElement;
    readonly body: HTMLDivElement;
}

interface RangeField {
    readonly field: HTMLDivElement;
    readonly input: HTMLInputElement;
    readonly output: HTMLOutputElement;
}

interface CheckField {
    readonly row: HTMLLabelElement;
    readonly input: HTMLInputElement;
}

interface ColorField {
    readonly row: HTMLDivElement;
    readonly canvas: HTMLCanvasElement;
    readonly hue: HTMLInputElement;
    readonly hex: HTMLInputElement;
    readonly preview: HTMLSpanElement;
    hueValue: number;
    saturation: number;
    brightness: number;
    hexValue: string;
    dragging: boolean;
}

interface MessageAction {
    readonly label: string;
    readonly command: AppCommand;
}

interface MessageModel {
    readonly visible: boolean;
    readonly tone: 'idle' | 'loading' | 'error';
    readonly title: string;
    readonly body: string;
    readonly meta: string;
    readonly actions: readonly MessageAction[];
}

interface PanelRefs {
    readonly shell: HTMLDivElement;
    readonly hudCamera: HTMLElement;
    readonly hudHands: HTMLElement;
    readonly hudFps: HTMLElement;
    readonly hudMode: HTMLElement;
    readonly hudRestore: HTMLButtonElement;
    readonly message: HTMLElement;
    readonly messageTitle: HTMLElement;
    readonly messageBody: HTMLElement;
    readonly messageMeta: HTMLElement;
    readonly messageActions: HTMLElement;
    readonly toolCamera: HTMLButtonElement;
    readonly toolSource: HTMLButtonElement;
    readonly toolMirror: HTMLButtonElement;
    readonly toolDim: HTMLButtonElement;
    readonly toolPreset: HTMLButtonElement;
    readonly toolFx: HTMLButtonElement;
    readonly toolHide: HTMLButtonElement;
    readonly toolSettings: HTMLButtonElement;
    readonly drawer: HTMLElement;
    readonly drawerClose: HTMLButtonElement;
    readonly drawerStatus: HTMLElement;
    readonly drawerDevice: HTMLElement;
    readonly drawerError: HTMLElement;
    readonly presetButtons: ReadonlyMap<BuiltinPresetId, HTMLButtonElement>;
    readonly paletteValue: HTMLElement;
    readonly colorFields: ReadonlyMap<PathId, ColorField>;
    readonly widthInput: HTMLInputElement;
    readonly widthValue: HTMLOutputElement;
    readonly glowInput: HTMLInputElement;
    readonly glowValue: HTMLOutputElement;
    readonly nodesInput: HTMLInputElement;
    readonly mirrorInput: HTMLInputElement;
    readonly dimInput: HTMLInputElement;
    readonly fpsInput: HTMLInputElement;
    readonly fxInput: HTMLInputElement;
    readonly toleranceInput: HTMLInputElement;
    readonly toleranceValue: HTMLOutputElement;
    readonly scaleInput: HTMLInputElement;
    readonly scaleValue: HTMLOutputElement;
    readonly resetButton: HTMLButtonElement;
}


function make<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    return node;
}

function makeIcon(name: string): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'st-icon');
    svg.setAttribute('width', String(UI_SPEC.iconSizePx));
    svg.setAttribute('height', String(UI_SPEC.iconSizePx));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#st-i-${name}`);
    svg.appendChild(use);
    return svg;
}

function setText(node: HTMLElement, text: string): void {
    if (node.textContent !== text) {
        node.textContent = text;
    }
}

function setAttr(node: Element, name: string, value: string): void {
    if (node.getAttribute(name) !== value) {
        node.setAttribute(name, value);
    }
}

function setPressed(node: HTMLElement, pressed: boolean): void {
    setAttr(node, 'aria-pressed', pressed ? 'true' : 'false');
}

function setPaletteVars(node: HTMLElement, palette: Palette): void {
    node.style.setProperty('--st-p0', palette[0]);
    node.style.setProperty('--st-p1', palette[1]);
    node.style.setProperty('--st-p2', palette[2]);
    node.style.setProperty('--st-p3', palette[3]);
    node.style.setProperty('--st-p4', palette[4]);
}

function formatValue(value: number): string {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
}


interface Rgb {
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

function clamp01(value: number): number {
    return Math.min(1, Math.max(0, value));
}

function hsvToRgb(hue: number, saturation: number, value: number): Rgb {
    const h = ((hue % 360) + 360) % 360;
    const s = clamp01(saturation);
    const v = clamp01(value);
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) {
        r = c;
        g = x;
    } else if (h < 120) {
        r = x;
        g = c;
    } else if (h < 180) {
        g = c;
        b = x;
    } else if (h < 240) {
        g = x;
        b = c;
    } else if (h < 300) {
        r = x;
        b = c;
    } else {
        r = c;
        b = x;
    }
    return {
        r: Math.round((r + m) * 255),
        g: Math.round((g + m) * 255),
        b: Math.round((b + m) * 255),
    };
}

function rgbToHsv(rgb: Rgb): { readonly h: number; readonly s: number; readonly v: number } {
    const r = rgb.r / 255;
    const g = rgb.g / 255;
    const b = rgb.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    let hue = 0;
    if (delta > 0) {
        if (max === r) {
            hue = 60 * (((g - b) / delta) % 6);
        } else if (max === g) {
            hue = 60 * ((b - r) / delta + 2);
        } else {
            hue = 60 * ((r - g) / delta + 4);
        }
    }
    if (hue < 0) {
        hue += 360;
    }
    return { h: hue, s: max === 0 ? 0 : delta / max, v: max };
}

function parseHex(value: string): Rgb | null {
    const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
    if (match === null) {
        return null;
    }
    const chunk = match[1];
    if (chunk === undefined) {
        return null;
    }
    return {
        r: parseInt(chunk.slice(0, 2), 16),
        g: parseInt(chunk.slice(2, 4), 16),
        b: parseInt(chunk.slice(4, 6), 16),
    };
}

function rgbToHex(rgb: Rgb): string {
    const hex = (channel: number): string =>
        Math.min(255, Math.max(0, channel)).toString(16).padStart(2, '0');
    return `#${hex(rgb.r)}${hex(rgb.g)}${hex(rgb.b)}`;
}

function hsvToHex(hue: number, saturation: number, value: number): string {
    return rgbToHex(hsvToRgb(hue, saturation, value));
}

function drawSpectrum(field: ColorField): void {
    const context = field.canvas.getContext('2d');
    if (context === null) {
        return;
    }
    const width = field.canvas.width;
    const height = field.canvas.height;

    context.fillStyle = hsvToHex(field.hueValue, 1, 1);
    context.fillRect(0, 0, width, height);

    const white = context.createLinearGradient(0, 0, width, 0);
    white.addColorStop(0, 'rgba(255, 255, 255, 1)');
    white.addColorStop(1, 'rgba(255, 255, 255, 0)');
    context.fillStyle = white;
    context.fillRect(0, 0, width, height);

    const black = context.createLinearGradient(0, 0, 0, height);
    black.addColorStop(0, 'rgba(0, 0, 0, 0)');
    black.addColorStop(1, 'rgba(0, 0, 0, 1)');
    context.fillStyle = black;
    context.fillRect(0, 0, width, height);

    const x = clamp01(field.saturation) * (width - 1);
    const y = (1 - clamp01(field.brightness)) * (height - 1);
    context.strokeStyle = '#ffffff';
    context.lineWidth = 1;
    context.strokeRect(Math.round(x) - 3.5, Math.round(y) - 3.5, 7, 7);
    context.strokeStyle = '#000000';
    context.strokeRect(Math.round(x) - 4.5, Math.round(y) - 4.5, 9, 9);
    context.strokeStyle = '#ffffff';
    context.strokeRect(Math.round(x) - 4.5, Math.round(y) - 4.5, 9, 9);
}

function syncFieldColor(field: ColorField, hex: string, writeHexInput: boolean): void {
    const rgb = parseHex(hex);
    if (rgb === null) {
        return;
    }
    const hsv = rgbToHsv(rgb);
    field.hueValue = hsv.h;
    field.saturation = hsv.s;
    field.brightness = hsv.v;
    if (writeHexInput && document.activeElement !== field.hex) {
        field.hex.value = hex;
    }
    field.hue.value = String(Math.round(hsv.h));
    field.preview.style.background = hex;
    field.hex.removeAttribute('data-invalid');
    if (field.hexValue !== hex) {
        field.hexValue = hex;
        drawSpectrum(field);
    }
}

function makeColorField(pathId: PathId): ColorField {
    const row = make('div', 'st-color');

    const head = make('div', 'st-color__head');
    const tag = make('span', 'st-color__tag');
    tag.textContent = pathId;
    const name = make('span', 'st-color__name');
    name.textContent = PATH_FINGER_NAMES[pathId];
    const preview = make('span', 'st-color__preview');
    preview.style.background = '#ffffff';
    preview.setAttribute('aria-hidden', 'true');
    head.append(tag, name, preview);

    const canvas = make('canvas', 'st-color__canvas');
    canvas.width = 160;
    canvas.height = 60;
    canvas.setAttribute('aria-label', `spectrum ${pathId} (${PATH_FINGER_NAMES[pathId]})`);
    canvas.setAttribute('role', 'img');

    const controls = make('div', 'st-color__controls');
    const hue = make('input', 'st-range st-color__hue');
    hue.type = 'range';
    hue.min = '0';
    hue.max = '360';
    hue.step = '1';
    hue.value = '0';
    hue.setAttribute('aria-label', `hue ${pathId}`);

    const hex = make('input', 'st-color__hex');
    hex.type = 'text';
    hex.maxLength = 7;
    hex.spellcheck = false;
    hex.autocomplete = 'off';
    hex.value = '#ffffff';
    hex.setAttribute('aria-label', `hex ${pathId} (${PATH_FINGER_NAMES[pathId]})`);
    controls.append(hue, hex);

    row.append(head, canvas, controls);
    return {
        row,
        canvas,
        hue,
        hex,
        preview,
        hueValue: 0,
        saturation: 0,
        brightness: 1,
        hexValue: '',
        dragging: false,
    };
}

function makeTool(tool: string, iconName: string, label: string): HTMLButtonElement {
    const button = make('button', 'st-tool');
    button.type = 'button';
    button.dataset['tool'] = tool;
    button.setAttribute('aria-label', label);
    button.setAttribute('data-tip', label);
    button.appendChild(makeIcon(iconName));
    return button;
}

function makeSection(title: string): Section {
    const section = make('section', 'st-section');
    const heading = make('h2', 'st-section__title');
    heading.textContent = title;
    const body = make('div', 'st-section__body');
    section.append(heading, body);
    return { section, body };
}

function makeRangeField(
    id: string,
    label: string,
    range: RangeSpec,
    unit: string,
): RangeField {
    const field = make('div', 'st-field');
    const head = make('div', 'st-field__head');
    const labelNode = make('label', 'st-field__label');
    labelNode.htmlFor = id;
    labelNode.textContent = label;
    const output = make('output', 'st-field__value');
    output.setAttribute('for', id);
    output.dataset['unit'] = unit;
    head.append(labelNode, output);

    const input = make('input', 'st-range');
    input.type = 'range';
    input.id = id;
    input.min = String(range.min);
    input.max = String(range.max);
    input.step = String(range.step);
    input.setAttribute('aria-label', `${label} (${unit})`);

    field.append(head, input);
    return { field, input, output };
}

function makeCheckbox(id: string, label: string): CheckField {
    const row = make('label', 'st-check');
    const input = make('input', 'st-check__input');
    input.type = 'checkbox';
    input.id = id;
    const box = make('span', 'st-check__box');
    box.setAttribute('aria-hidden', 'true');
    const text = make('span', 'st-check__label');
    text.textContent = label;
    row.append(input, box, text);
    return { row, input };
}

function makePresetButton(presetId: BuiltinPresetId): HTMLButtonElement {
    const button = make('button', 'st-preset');
    button.type = 'button';
    button.dataset['preset'] = presetId;
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-label', `preset ${PRESETS[presetId].label}`);
    const strip = make('span', 'st-preset__strip');
    strip.setAttribute('aria-hidden', 'true');
    setPaletteVars(strip, PRESETS[presetId].palette);
    const label = make('span', 'st-preset__label');
    label.textContent = PRESETS[presetId].label;
    button.append(strip, label);
    return button;
}

function makeHudRow(key: string): { row: HTMLDivElement; value: HTMLSpanElement } {
    const row = make('div', 'st-hud__row');
    const keyNode = make('span', 'st-hud__key');
    keyNode.textContent = key;
    const value = make('span', 'st-hud__val');
    value.textContent = '—';
    row.append(keyNode, value);
    return { row, value };
}


function buildMessage(state: AppState): MessageModel {
    const camera = state.camera;
    const error = camera.error;

    if (camera.status === 'ready') {
        return {
            visible: false,
            tone: 'idle',
            title: '',
            body: '',
            meta: '',
            actions: [],
        };
    }

    if (camera.status === 'starting') {
        return {
            visible: true,
            tone: 'loading',
            title: 'camera starting',
            body: 'requesting camera permission, starting the stream, and loading the on-device hand model.',
            meta: 'off remains available from the command bar.',
            actions: [{ label: 'stop', command: { type: 'camera.stop' } }],
        };
    }

    if (camera.status === 'error' && error !== null) {
        const actions: MessageAction[] = [];
        if (error.recoverable) {
            actions.push({ label: 'retry', command: { type: 'camera.start' } });
        }
        return {
            visible: true,
            tone: 'error',
            title: `error / ${error.code}`,
            body: `${CAMERA_ERROR_LABEL[error.code]}. ${error.message} the rest of the panel stays usable.`,
            meta: `${error.recoverable ? 'recoverable' : 'not recoverable'}${error.detail === null ? '' : ` · ${error.detail}`}`,
            actions,
        };
    }

    if (camera.status === 'error') {
        return {
            visible: true,
            tone: 'error',
            title: 'error / unknown',
            body: 'the camera reported an error without details. the rest of the panel stays usable.',
            meta: 'retry from the command bar.',
            actions: [{ label: 'retry', command: { type: 'camera.start' } }],
        };
    }

    const noDevice = camera.devices.length === 0;
    return {
        visible: true,
        tone: 'idle',
        title: 'camera off',
        body: noDevice
            ? 'no video input detected. connect a camera, then cycle source after the device is listed.'
            : 'video and tracking are idle. start the camera from the command bar.',
        meta: noDevice ? 'source list is empty.' : `${camera.devices.length} video input${camera.devices.length === 1 ? '' : 's'} available.`,
        actions: [{ label: 'start camera', command: { type: 'camera.start' } }],
    };
}

function applyMessageModel(panel: PanelRefs, model: MessageModel, dispatch: (command: AppCommand) => void): void {
    panel.message.hidden = !model.visible;
    if (!model.visible) {
        panel.messageActions.replaceChildren();
        return;
    }
    setAttr(panel.message, 'data-tone', model.tone);
    setText(panel.messageTitle, model.title);
    setText(panel.messageBody, model.body);
    setText(panel.messageMeta, model.meta);
    panel.messageActions.replaceChildren();
    for (const action of model.actions) {
        const button = make('button', 'st-button');
        button.type = 'button';
        button.textContent = action.label;
        button.addEventListener('click', () => dispatch(action.command));
        panel.messageActions.appendChild(button);
    }
}


function buildPanel(): PanelRefs {
    const shell = make('div', 'st-shell');
    shell.dataset['drawer'] = 'closed';
    shell.dataset['hud'] = 'visible';
    shell.dataset['camera'] = 'off';
    shell.dataset['mode'] = 'tracking';
    shell.dataset['dim'] = 'normal';
    shell.dataset['mirror'] = 'true';

    const icons = make('div', 'st-icons');
    icons.setAttribute('aria-hidden', 'true');
    icons.innerHTML = iconsSource;

    const stage = make('main', 'st-stage');
    stage.dataset['role'] = 'viewport';
    stage.setAttribute('aria-label', 'camera stage');

    const videoSlot = make('div', 'st-video-mask');
    videoSlot.dataset['role'] = 'video-slot';

    const linesCanvas = make('canvas', 'st-canvas');
    linesCanvas.dataset['role'] = 'lines-canvas';
    linesCanvas.setAttribute('aria-hidden', 'true');

    const atomCanvas = make('canvas', 'st-canvas');
    atomCanvas.dataset['role'] = 'atom-canvas';
    atomCanvas.setAttribute('aria-hidden', 'true');

    const hud = make('section', 'st-hud');
    hud.dataset['role'] = 'hud';
    hud.setAttribute('aria-label', 'telemetry');

    const hudCameraRow = makeHudRow('cam');
    const hudHandsRow = makeHudRow('hands');
    const hudFpsRow = makeHudRow('fps');
    const hudModeRow = makeHudRow('mode');
    hud.append(
        hudCameraRow.row,
        hudHandsRow.row,
        hudFpsRow.row,
        hudModeRow.row,
    );

    const hudRestore = make('button', 'st-hud__restore');
    hudRestore.type = 'button';
    hudRestore.setAttribute('aria-label', 'restore interface');
    hudRestore.setAttribute('data-tip', 'restore interface');
    hudRestore.appendChild(makeIcon('restore'));
    hud.appendChild(hudRestore);

    const message = make('div', 'st-message');
    message.dataset['role'] = 'stage-message';
    message.setAttribute('role', 'status');
    message.setAttribute('aria-live', 'polite');
    message.setAttribute('aria-atomic', 'true');
    message.hidden = true;
    const messageTitle = make('p', 'st-message__title');
    const messageBody = make('p', 'st-message__body');
    const messageMeta = make('p', 'st-message__meta');
    const messageActions = make('div', 'st-message__actions');
    message.append(messageTitle, messageBody, messageMeta, messageActions);

    const toolbar = make('div', 'st-command');
    toolbar.dataset['role'] = 'command-bar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'primary controls');
    toolbar.setAttribute('aria-orientation', 'horizontal');

    const toolCamera = makeTool('camera', 'camera', 'start camera');
    const toolSource = makeTool('source', 'switch', 'cycle camera source');
    const toolMirror = makeTool('mirror', 'mirror', 'mirror video');
    const toolDim = makeTool('dim', 'dim', 'dim video to 50%');
    const toolPreset = makeTool('preset', 'palette', 'cycle palette');
    toolPreset.classList.add('st-tool--preset');
    const toolFx = makeTool('fx', 'fx', 'fx complex');
    toolFx.setAttribute('aria-pressed', 'false');
    const toolHide = makeTool('hide', 'hide', 'hide interface');
    const toolSettings = makeTool('settings', 'settings', 'open panel');
    toolSettings.setAttribute('aria-expanded', 'false');
    toolSettings.setAttribute('aria-controls', 'st-drawer');

    toolbar.append(
        toolCamera,
        toolSource,
        toolMirror,
        toolDim,
        toolPreset,
        toolFx,
        toolHide,
        toolSettings,
    );

    const drawer = make('aside', 'st-drawer');
    drawer.id = 'st-drawer';
    drawer.dataset['role'] = 'drawer';
    drawer.setAttribute('aria-label', 'settings panel');
    drawer.setAttribute('aria-hidden', 'true');
    drawer.hidden = true;

    const drawerHead = make('header', 'st-drawer__head');
    const drawerTitle = make('h2', 'st-drawer__title');
    drawerTitle.textContent = 'panel';
    const drawerClose = make('button', 'st-icon-button');
    drawerClose.type = 'button';
    drawerClose.setAttribute('aria-label', 'close panel');
    drawerClose.appendChild(makeIcon('close'));
    drawerHead.append(drawerTitle, drawerClose);

    const drawerBody = make('div', 'st-drawer__body');

    const cameraSection = makeSection('camera');
    const statusRow = make('div', 'st-row');
    const statusKey = make('span', 'st-row__key');
    statusKey.textContent = 'status';
    const drawerStatus = make('span', 'st-row__val');
    drawerStatus.textContent = 'off';
    statusRow.append(statusKey, drawerStatus);

    const deviceRow = make('div', 'st-row');
    const deviceKey = make('span', 'st-row__key');
    deviceKey.textContent = 'source';
    const drawerDevice = make('span', 'st-row__val');
    drawerDevice.textContent = '—';
    deviceRow.append(deviceKey, drawerDevice);

    const drawerError = make('p', 'st-note');
    drawerError.hidden = true;

    cameraSection.body.append(statusRow, deviceRow, drawerError);

    const paletteSection = makeSection('palette');
    const presetRow = make('div', 'st-presets');
    const presetButtons = new Map<BuiltinPresetId, HTMLButtonElement>();
    for (const presetId of PRESET_ORDER) {
        const button = makePresetButton(presetId);
        presetButtons.set(presetId, button);
        presetRow.appendChild(button);
    }

    const paletteRow = make('div', 'st-row');
    const paletteKey = make('span', 'st-row__key');
    paletteKey.textContent = 'active';
    const paletteValue = make('span', 'st-row__val');
    paletteValue.textContent = 'cyber-neon';
    paletteRow.append(paletteKey, paletteValue);

    const colorFields = new Map<PathId, ColorField>();
    paletteSection.body.append(presetRow, paletteRow);
    for (const pathId of PATH_IDS) {
        const field = makeColorField(pathId);
        colorFields.set(pathId, field);
        paletteSection.body.appendChild(field.row);
    }

    const lineSection = makeSection('line');
    const widthField = makeRangeField('st-range-width', 'width', CONFIG_RANGES.lineWidthPx, 'px');
    const glowField = makeRangeField('st-range-glow', 'glow', CONFIG_RANGES.glowPercent, '%');
    const nodesField = makeCheckbox('st-check-nodes', 'fingertip nodes');
    lineSection.body.append(widthField.field, glowField.field, nodesField.row);

    const viewSection = makeSection('view');
    const mirrorField = makeCheckbox('st-check-mirror', 'mirror video');
    const dimField = makeCheckbox('st-check-dim', 'dim video 50%');
    const fpsField = makeCheckbox('st-check-fps', '60 fps target');
    const fxField = makeCheckbox('st-check-fx', 'fx mode complex');
    viewSection.body.append(mirrorField.row, dimField.row, fpsField.row, fxField.row);

    const gestureSection = makeSection('gesture');
    const toleranceField = makeRangeField(
        'st-range-tolerance',
        'vertical tolerance',
        CONFIG_RANGES.verticalToleranceDeg,
        '°',
    );
    const scaleField = makeRangeField('st-range-scale', 'atom scale', CONFIG_RANGES.atomScale, '×');
    gestureSection.body.append(toleranceField.field, scaleField.field);

    const resetSection = makeSection('reset');
    const resetButton = make('button', 'st-button st-button--wide');
    resetButton.type = 'button';
    resetButton.appendChild(makeIcon('reset'));
    const resetLabel = make('span', 'st-button__label');
    resetLabel.textContent = 'restore defaults';
    resetButton.appendChild(resetLabel);
    const resetNote = make('p', 'st-note');
    resetNote.textContent = 'visual and gesture only. camera, source, telemetry and panel visibility stay as they are.';
    resetSection.body.append(resetButton, resetNote);

    drawerBody.append(
        cameraSection.section,
        paletteSection.section,
        lineSection.section,
        viewSection.section,
        gestureSection.section,
        resetSection.section,
    );
    drawer.append(drawerHead, drawerBody);

    stage.append(videoSlot, linesCanvas, atomCanvas, hud, message, toolbar, drawer);
    shell.append(icons, stage);

    return {
        shell,
        hudCamera: hudCameraRow.value,
        hudHands: hudHandsRow.value,
        hudFps: hudFpsRow.value,
        hudMode: hudModeRow.value,
        hudRestore,
        message,
        messageTitle,
        messageBody,
        messageMeta,
        messageActions,
        toolCamera,
        toolSource,
        toolMirror,
        toolDim,
        toolPreset,
        toolFx,
        toolHide,
        toolSettings,
        drawer,
        drawerClose,
        drawerStatus,
        drawerDevice,
        drawerError,
        presetButtons,
        paletteValue,
        colorFields,
        widthInput: widthField.input,
        widthValue: widthField.output,
        glowInput: glowField.input,
        glowValue: glowField.output,
        nodesInput: nodesField.input,
        mirrorInput: mirrorField.input,
        dimInput: dimField.input,
        fpsInput: fpsField.input,
        fxInput: fxField.input,
        toleranceInput: toleranceField.input,
        toleranceValue: toleranceField.output,
        scaleInput: scaleField.input,
        scaleValue: scaleField.output,
        resetButton,
    };
}


export const createControlPanel: CreateControlPanel = (deps) => {
    const commands = deps.commands;
    let panel: PanelRefs | null = null;
    let lastState: AppState | null = null;
    let messageKey = '';
    let lastPaletteKey = '';
    let lastShellKey = '';
    let lastToolsKey = '';
    let lastDrawerKey = '';

    const fpsTimes = new Float64Array(FPS_CAPACITY);
    let fpsCount = 0;
    let fpsIndex = 0;
    let lastHudFps: number | null = null;

    function recordFrameTime(nowMs: number): void {
        fpsTimes[fpsIndex] = nowMs;
        fpsIndex = (fpsIndex + 1) % FPS_CAPACITY;
        if (fpsCount < FPS_CAPACITY) {
            fpsCount += 1;
        }
    }

    function readFps(nowMs: number): number | null {
        if (fpsCount < 6) {
            return null;
        }
        const oldestIndex = fpsCount < FPS_CAPACITY ? 0 : fpsIndex;
        const span = nowMs - fpsTimes[oldestIndex];
        if (!(span >= 250)) {
            return null;
        }
        return ((fpsCount - 1) * 1000) / span;
    }

    function resetFps(): void {
        fpsCount = 0;
        fpsIndex = 0;
        lastHudFps = null;
    }

    function isEditableTarget(target: EventTarget | null): boolean {
        if (!(target instanceof HTMLElement)) {
            return false;
        }
        if (target.isContentEditable) {
            return true;
        }
        const tag = target.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }

    function handleKeyDown(event: KeyboardEvent): void {
        if (event.defaultPrevented || event.repeat) {
            return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) {
            return;
        }
        if (isEditableTarget(event.target)) {
            return;
        }
        switch (event.key.toLowerCase()) {
            case 'h':
                commands.dispatch({ type: 'ui.toggle-hud' });
                break;
            case 'm':
                commands.dispatch({ type: 'view.toggle-mirror' });
                break;
            case 'd':
                commands.dispatch({ type: 'view.cycle-dim' });
                break;
            case 'f':
                commands.dispatch({ type: 'view.toggle-fx' });
                break;
            case '1':
                commands.dispatch({ type: 'config.select-preset', presetId: PRESET_ORDER[0] });
                break;
            case '2':
                commands.dispatch({ type: 'config.select-preset', presetId: PRESET_ORDER[1] });
                break;
            case '3':
                commands.dispatch({ type: 'config.select-preset', presetId: PRESET_ORDER[2] });
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    function applyMetrics(target: PanelRefs): void {
        const style = target.shell.style;
        style.setProperty('--st-offset', `${UI_SPEC.hudOffsetPx}px`);
        style.setProperty('--st-tool', `${UI_SPEC.buttonSizePx}px`);
        style.setProperty('--st-drawer-w', `${UI_SPEC.drawerWidthPx}px`);
        style.setProperty('--st-icon', `${UI_SPEC.iconSizePx}px`);
        style.setProperty('--st-command-bottom', `${UI_SPEC.commandBarBottomPx}px`);
    }

    function applyRange(
        input: HTMLInputElement,
        output: HTMLOutputElement,
        value: number,
        unit: string,
    ): void {
        const raw = String(value);
        if (document.activeElement !== input && input.value !== raw) {
            input.value = raw;
        }
        setText(output, `${formatValue(value)} ${unit}`);
    }

    function applyFps(target: PanelRefs, state: AppState, nowMs: number): void {
        if (state.camera.status !== 'ready') {
            lastHudFps = null;
            setText(target.hudFps, '0.0');
            return;
        }
        const fps = readFps(nowMs);
        if (fps === null) {
            lastHudFps = null;
            setText(target.hudFps, '—');
            return;
        }
        if (lastHudFps !== null && Math.abs(fps - lastHudFps) < 0.5) {
            return;
        }
        lastHudFps = fps;
        setText(target.hudFps, fps.toFixed(1));
    }

    function applyTools(target: PanelRefs, state: AppState): void {
        const camera = state.camera;
        const visual = state.config.visual;
        const on = camera.status === 'ready' || camera.status === 'starting';
        setPressed(target.toolCamera, on);
        setAttr(target.toolCamera, 'aria-label', on ? 'stop camera' : 'start camera');
        setAttr(target.toolCamera, 'data-tip', on ? 'stop camera' : 'start camera');

        target.toolSource.disabled = camera.devices.length <= 1;
        setAttr(
            target.toolSource,
            'data-tip',
            `cycle source · ${camera.devices.length} device${camera.devices.length === 1 ? '' : 's'}`,
        );

        setPressed(target.toolMirror, visual.mirror);
        setAttr(target.toolMirror, 'data-tip', visual.mirror ? 'mirror on' : 'mirror off');

        const dimmed = visual.dimMode === 'dim50';
        setPressed(target.toolDim, dimmed);
        setAttr(target.toolDim, 'data-tip', dimmed ? 'video dimmed 50%' : 'video 100%');

        setAttr(target.toolPreset, 'data-tip', `cycle palette · ${visual.paletteId}`);
        const paletteKey = visual.palette.join(',');
        if (paletteKey !== lastPaletteKey) {
            lastPaletteKey = paletteKey;
            setPaletteVars(target.toolPreset, visual.palette);
        }

        const complex = visual.fxMode === 'complex';
        setPressed(target.toolFx, complex);
        setAttr(target.toolFx, 'data-tip', complex ? 'fx complex on' : 'fx complex off');
    }

    function applyDrawer(target: PanelRefs, state: AppState): void {
        const camera = state.camera;
        const visual = state.config.visual;
        const gesture = state.config.gesture;

        setText(target.drawerStatus, CAMERA_STATUS_LABEL[camera.status]);

        const active =
            camera.activeDeviceId === null
                ? null
                : camera.devices.find((device) => device.deviceId === camera.activeDeviceId) ?? null;
        if (active !== null) {
            setText(target.drawerDevice, active.label);
        } else {
            setText(target.drawerDevice, camera.devices.length === 0 ? 'none' : 'not selected');
        }

        if (camera.error === null) {
            target.drawerError.hidden = true;
        } else {
            target.drawerError.hidden = false;
            setText(target.drawerError, `${camera.error.code} · ${camera.error.message}`);
        }

        setText(target.paletteValue, visual.paletteId);
        for (const [presetId, button] of target.presetButtons) {
            setPressed(button, visual.paletteId === presetId);
        }

        for (let index = 0; index < PATH_IDS.length; index += 1) {
            const pathId = PATH_IDS[index];
            const hex = visual.palette[index];
            if (pathId === undefined || hex === undefined) {
                continue;
            }
            const field = target.colorFields.get(pathId);
            if (field !== undefined) {
                syncFieldColor(field, hex, true);
            }
        }

        applyRange(target.widthInput, target.widthValue, visual.lineWidthPx, 'px');
        applyRange(target.glowInput, target.glowValue, visual.glowPercent, '%');
        applyRange(target.toleranceInput, target.toleranceValue, gesture.verticalToleranceDeg, '°');
        applyRange(target.scaleInput, target.scaleValue, gesture.atomScale, '×');

        target.nodesInput.checked = visual.showFingertipNodes;
        target.mirrorInput.checked = visual.mirror;
        target.dimInput.checked = visual.dimMode === 'dim50';
        target.fpsInput.checked = visual.fpsTarget === 60;
        target.fxInput.checked = visual.fxMode === 'complex';
    }

    function applyState(target: PanelRefs, state: AppState, nowMs: number): void {
        const camera = state.camera;
        const visual = state.config.visual;
        const gesture = state.config.gesture;
        const open = state.ui.drawerOpen;

        const shellKey = [
            state.mode,
            camera.status,
            visual.dimMode,
            visual.mirror ? 'true' : 'false',
            state.ui.hudHidden ? 'hidden' : 'visible',
            open ? 'open' : 'closed',
        ].join('|');
        if (shellKey !== lastShellKey) {
            lastShellKey = shellKey;
            target.shell.dataset['mode'] = state.mode;
            target.shell.dataset['camera'] = camera.status;
            target.shell.dataset['dim'] = visual.dimMode;
            target.shell.dataset['mirror'] = visual.mirror ? 'true' : 'false';
            target.shell.dataset['hud'] = state.ui.hudHidden ? 'hidden' : 'visible';
            target.shell.dataset['drawer'] = open ? 'open' : 'closed';

            target.drawer.hidden = !open;
            target.drawer.toggleAttribute('inert', !open);
            setAttr(target.drawer, 'aria-hidden', open ? 'false' : 'true');
            setAttr(target.toolSettings, 'aria-expanded', open ? 'true' : 'false');
            setAttr(target.toolSettings, 'aria-label', open ? 'close panel' : 'open panel');
            setAttr(target.toolSettings, 'data-tip', open ? 'close panel' : 'open panel');
        }

        setText(target.hudCamera, CAMERA_STATUS_LABEL[camera.status]);
        setText(target.hudHands, String(Math.max(0, Math.min(2, state.hands))));
        setText(target.hudMode, state.mode);
        applyFps(target, state, nowMs);

        const toolsKey = [
            camera.status,
            camera.devices.length,
            visual.mirror ? 'true' : 'false',
            visual.dimMode,
            visual.fxMode,
            visual.palette.join(','),
        ].join('|');
        if (toolsKey !== lastToolsKey) {
            lastToolsKey = toolsKey;
            applyTools(target, state);
        }

        const drawerKey = [
            camera.status,
            camera.activeDeviceId ?? 'none',
            camera.devices.map((device) => `${device.deviceId}:${device.label}`).join(','),
            camera.error === null
                ? 'none'
                : `${camera.error.code}:${camera.error.recoverable}:${camera.error.message}:${camera.error.detail ?? ''}`,
            visual.paletteId,
            visual.palette.join(','),
            visual.lineWidthPx,
            visual.glowPercent,
            visual.showFingertipNodes ? 'true' : 'false',
            visual.dimMode,
            visual.mirror ? 'true' : 'false',
            visual.fpsTarget,
            visual.fxMode,
            gesture.verticalToleranceDeg,
            gesture.atomScale,
        ].join('|');
        if (drawerKey !== lastDrawerKey) {
            lastDrawerKey = drawerKey;
            applyDrawer(target, state);
        }

        const key = `${camera.status}|${camera.devices.length}|${camera.error === null
            ? 'none'
            : `${camera.error.code}:${camera.error.recoverable}:${camera.error.message}:${camera.error.detail ?? ''}`
            }`;
        if (key !== messageKey) {
            messageKey = key;
            applyMessageModel(target, buildMessage(state), (command) => commands.dispatch(command));
        }
    }

    function bindColorField(field: ColorField, pathId: PathId): void {
        const dispatchHex = (hex: string, writeInput: boolean): void => {
            if (writeInput) {
                field.hex.value = hex;
            }
            field.preview.style.background = hex;
            field.hex.removeAttribute('data-invalid');
            field.hexValue = hex;
            drawSpectrum(field);
            commands.dispatch({ type: 'config.set-path-color', pathId, hex });
        };

        const readPointer = (event: PointerEvent): void => {
            const rect = field.canvas.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) {
                return;
            }
            const saturation = clamp01((event.clientX - rect.left) / rect.width);
            const value = 1 - clamp01((event.clientY - rect.top) / rect.height);
            field.saturation = saturation;
            field.brightness = value;
            dispatchHex(
                hsvToHex(field.hueValue, saturation, value),
                true,
            );
        };

        field.canvas.addEventListener('pointerdown', (event) => {
            field.dragging = true;
            try {
                field.canvas.setPointerCapture(event.pointerId);
            } catch {
            }
            readPointer(event);
            event.preventDefault();
        });
        field.canvas.addEventListener('pointermove', (event) => {
            if (field.dragging) {
                readPointer(event);
            }
        });
        const releasePointer = (): void => {
            field.dragging = false;
        };
        field.canvas.addEventListener('pointerup', releasePointer);
        field.canvas.addEventListener('pointercancel', releasePointer);

        field.hue.addEventListener('input', () => {
            field.hueValue = Number(field.hue.value);
            if (field.saturation < 0.02) {
                field.saturation = 1;
            }
            if (field.brightness < 0.02) {
                field.brightness = 1;
            }
            dispatchHex(
                hsvToHex(field.hueValue, field.saturation, field.brightness),
                true,
            );
        });

        field.hex.addEventListener('input', () => {
            const rgb = parseHex(field.hex.value);
            if (rgb === null) {
                field.hex.setAttribute('data-invalid', 'true');
                return;
            }
            const hex = rgbToHex(rgb);
            syncFieldColor(field, hex, false);
            dispatchHex(hex, false);
        });
        field.hex.addEventListener('blur', () => {
            field.hex.removeAttribute('data-invalid');
            const index = PATH_IDS.indexOf(pathId);
            const fallback = lastState?.config.visual.palette[index] ?? '#ffffff';
            if (parseHex(field.hex.value) === null) {
                field.hex.value = fallback;
                syncFieldColor(field, fallback, true);
            }
        });
    }

    function bindEvents(target: PanelRefs): void {
        target.toolCamera.addEventListener('click', () => {
            const status = lastState === null ? 'off' : lastState.camera.status;
            const running = status === 'ready' || status === 'starting';
            commands.dispatch({ type: running ? 'camera.stop' : 'camera.start' });
        });
        target.toolSource.addEventListener('click', () => {
            commands.dispatch({ type: 'camera.cycle-source' });
        });
        target.toolMirror.addEventListener('click', () => {
            commands.dispatch({ type: 'view.toggle-mirror' });
        });
        target.toolDim.addEventListener('click', () => {
            commands.dispatch({ type: 'view.cycle-dim' });
        });
        target.toolPreset.addEventListener('click', () => {
            commands.dispatch({ type: 'config.cycle-preset' });
        });
        target.toolFx.addEventListener('click', () => {
            commands.dispatch({ type: 'view.toggle-fx' });
        });
        target.toolHide.addEventListener('click', () => {
            commands.dispatch({ type: 'ui.toggle-hud' });
        });
        target.hudRestore.addEventListener('click', () => {
            commands.dispatch({ type: 'ui.toggle-hud' });
        });
        target.toolSettings.addEventListener('click', () => {
            commands.dispatch({ type: 'ui.toggle-drawer' });
        });
        target.drawerClose.addEventListener('click', () => {
            commands.dispatch({ type: 'ui.toggle-drawer' });
        });

        for (const [presetId, button] of target.presetButtons) {
            button.addEventListener('click', () => {
                commands.dispatch({ type: 'config.select-preset', presetId });
            });
        }

        for (const [pathId, field] of target.colorFields) {
            bindColorField(field, pathId);
        }

        target.widthInput.addEventListener('input', () => {
            const value = Number(target.widthInput.value);
            setText(target.widthValue, `${formatValue(value)} px`);
            commands.dispatch({ type: 'config.patch', patch: { visual: { lineWidthPx: value } } });
        });
        target.glowInput.addEventListener('input', () => {
            const value = Number(target.glowInput.value);
            setText(target.glowValue, `${formatValue(value)} %`);
            commands.dispatch({ type: 'config.patch', patch: { visual: { glowPercent: value } } });
        });
        target.toleranceInput.addEventListener('input', () => {
            const value = Number(target.toleranceInput.value);
            setText(target.toleranceValue, `${formatValue(value)} °`);
            commands.dispatch({
                type: 'config.patch',
                patch: { gesture: { verticalToleranceDeg: value } },
            });
        });
        target.scaleInput.addEventListener('input', () => {
            const value = Number(target.scaleInput.value);
            setText(target.scaleValue, `${formatValue(value)} ×`);
            commands.dispatch({ type: 'config.patch', patch: { gesture: { atomScale: value } } });
        });

        target.nodesInput.addEventListener('change', () => {
            commands.dispatch({
                type: 'config.patch',
                patch: { visual: { showFingertipNodes: target.nodesInput.checked } },
            });
        });
        target.fpsInput.addEventListener('change', () => {
            commands.dispatch({
                type: 'config.patch',
                patch: { visual: { fpsTarget: target.fpsInput.checked ? 60 : 30 } },
            });
        });
        target.fxInput.addEventListener('change', () => {
            commands.dispatch({
                type: 'config.patch',
                patch: { visual: { fxMode: target.fxInput.checked ? 'complex' : 'standard' } },
            });
        });
        target.mirrorInput.addEventListener('change', () => {
            commands.dispatch({ type: 'view.toggle-mirror' });
        });
        target.dimInput.addEventListener('change', () => {
            commands.dispatch({ type: 'view.cycle-dim' });
        });
        target.resetButton.addEventListener('click', () => {
            commands.dispatch({ type: 'config.reset' });
        });
    }

    function mount(target: Element): void {
        if (panel !== null) {
            return;
        }
        const built = buildPanel();
        applyMetrics(built);
        bindEvents(built);
        target.appendChild(built.shell);
        window.addEventListener('keydown', handleKeyDown);
        panel = built;
        messageKey = '';
        lastPaletteKey = '';
        lastShellKey = '';
        lastToolsKey = '';
        lastDrawerKey = '';
        resetFps();
        if (lastState !== null) {
            applyState(built, lastState, performance.now());
        }
    }

    function render(state: AppState): void {
        lastState = state;
        const nowMs = performance.now();
        if (state.camera.status === 'ready') {
            recordFrameTime(nowMs);
        } else {
            resetFps();
        }
        if (panel === null) {
            return;
        }
        applyState(panel, state, nowMs);
    }

    function dispose(): void {
        window.removeEventListener('keydown', handleKeyDown);
        if (panel !== null) {
            panel.shell.remove();
            panel = null;
        }
        lastState = null;
        messageKey = '';
        lastPaletteKey = '';
        lastShellKey = '';
        lastToolsKey = '';
        lastDrawerKey = '';
        resetFps();
    }

    return { mount, render, dispose };
};
