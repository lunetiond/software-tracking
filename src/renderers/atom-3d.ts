
import * as THREE from 'three';
import {
    ATOM_SPEC,
    PATH_IDS,
    RENDER_LIMITS,
    TIMING,
    clamp,
    smoothstep,
    type AtomRenderer,
    type CreateAtomRenderer,
    type PathId,
    type RenderFrame,
    type SessionViewport,
} from '../core/contracts.ts';

const ORBIT_CAPACITY = ATOM_SPEC.orbitSampleCount;
const ELECTRON_COUNT = 5 * ATOM_SPEC.electronsPerOrbit;
const TRAIL_CAPACITY = 20;
const TRAIL_POINT_CAPACITY = ELECTRON_COUNT * TRAIL_CAPACITY;
const TRAIL_MS = TIMING.trailMs;

const NUCLEUS_OFFSETS: readonly (readonly [number, number, number])[] = [
    [0, 0, 0.22],
    [0.38, 0.16, -0.14],
    [-0.32, -0.26, 0.1],
    [0.14, -0.4, -0.2],
    [-0.18, 0.38, 0.26],
    [0.44, -0.1, 0.04],
    [-0.46, 0.08, -0.06],
];

const NUCLEUS_GLOW = '#9fd8ff';

interface OrbitSlot {
    readonly pathId: PathId;
    readonly geometry: THREE.BufferGeometry;
    readonly points: Float32Array;
    readonly line: THREE.LineLoop;
    readonly material: THREE.LineBasicMaterial;
    count: number;
}

interface TrailRing {
    readonly xyz: Float32Array;
    readonly times: Float64Array;
    head: number;
    size: number;
}

function makeTrailRing(): TrailRing {
    return {
        xyz: new Float32Array(TRAIL_CAPACITY * 3),
        times: new Float64Array(TRAIL_CAPACITY),
        head: 0,
        size: 0,
    };
}

function createGlowTexture(): THREE.Texture | null {
    if (typeof document === 'undefined') {
        return null;
    }
    const size = 64;
    const surface = document.createElement('canvas');
    surface.width = size;
    surface.height = size;
    const context = surface.getContext('2d');
    if (context === null) {
        return null;
    }
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.4, 'rgba(255,255,255,0.55)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
    const texture = new THREE.CanvasTexture(surface);
    texture.needsUpdate = true;
    return texture;
}

function pathIdToIndex(pathId: PathId): number {
    const index = PATH_IDS.indexOf(pathId);
    return index < 0 ? 0 : index;
}

export const createAtomRenderer: CreateAtomRenderer = (deps) => {
    const canvas = deps.canvas;
    let reported = false;

    const reportUnavailable = (reason: string): void => {
        if (reported) {
            return;
        }
        reported = true;
        canvas.dataset['atom'] = 'unavailable';
        console.error('[atom] atom 3d tidak tersedia :', reason);
        try {
            canvas.dispatchEvent(
                new CustomEvent('st-renderer-error', {
                    bubbles: true,
                    detail: { code: 'webgl', message: reason },
                }),
            );
        } catch {
        }
    };

    if (typeof document === 'undefined') {
        const disabled: AtomRenderer = {
            resize: () => undefined,
            render: () => undefined,
            clear: () => undefined,
            dispose: () => undefined,
        };
        return disabled;
    }

    let renderer: THREE.WebGLRenderer;
    try {
        renderer = new THREE.WebGLRenderer({
            canvas,
            alpha: true,
            antialias: true,
            depth: true,
            stencil: false,
            powerPreference: 'high-performance',
            premultipliedAlpha: false,
        });
    } catch (error) {
        reportUnavailable(error instanceof Error ? error.message : String(error));
        const disabled: AtomRenderer = {
            resize: () => undefined,
            render: () => undefined,
            clear: () => undefined,
            dispose: () => undefined,
        };
        return disabled;
    }

    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
        ATOM_SPEC.fovDeg,
        1,
        ATOM_SPEC.near,
        ATOM_SPEC.far,
    );
    camera.position.set(0, 0, ATOM_SPEC.cameraZ);
    camera.lookAt(0, 0, 0);

    const glowTexture = createGlowTexture();

    const orbits: OrbitSlot[] = [];
    const orbitColors: THREE.Color[] = PATH_IDS.map(() => new THREE.Color(0xffffff));
    const orbitGroup = new THREE.Group();
    orbitGroup.renderOrder = 1;
    for (const pathId of PATH_IDS) {
        const points = new Float32Array(ORBIT_CAPACITY * 3);
        const geometry = new THREE.BufferGeometry();
        const attribute = new THREE.BufferAttribute(points, 3);
        attribute.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute('position', attribute);
        geometry.setDrawRange(0, 0);
        const material = new THREE.LineBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0,
            depthWrite: false,
        });
        const line = new THREE.LineLoop(geometry, material);
        line.frustumCulled = false;
        line.renderOrder = 1;
        orbitGroup.add(line);
        orbits.push({ pathId, geometry, points, line, material, count: 0 });
    }
    scene.add(orbitGroup);

    const electronPositions = new Float32Array(ELECTRON_COUNT * 3);
    const electronColors = new Float32Array(ELECTRON_COUNT * 3);
    const electronGeometry = new THREE.BufferGeometry();
    const electronPositionAttr = new THREE.BufferAttribute(electronPositions, 3);
    electronPositionAttr.setUsage(THREE.DynamicDrawUsage);
    const electronColorAttr = new THREE.BufferAttribute(electronColors, 3);
    electronColorAttr.setUsage(THREE.DynamicDrawUsage);
    electronGeometry.setAttribute('position', electronPositionAttr);
    electronGeometry.setAttribute('color', electronColorAttr);
    electronGeometry.setDrawRange(0, 0);
    const electronMaterial = new THREE.PointsMaterial({
        size: 1,
        map: glowTexture,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        sizeAttenuation: true,
    });
    const electronPoints = new THREE.Points(electronGeometry, electronMaterial);
    electronPoints.frustumCulled = false;
    electronPoints.renderOrder = 3;
    scene.add(electronPoints);

    const coreGeometry = new THREE.BufferGeometry();
    const corePositions = new Float32Array(ELECTRON_COUNT * 3);
    const corePositionAttr = new THREE.BufferAttribute(corePositions, 3);
    corePositionAttr.setUsage(THREE.DynamicDrawUsage);
    coreGeometry.setAttribute('position', corePositionAttr);
    coreGeometry.setDrawRange(0, 0);
    const coreMaterial = new THREE.PointsMaterial({
        size: 1,
        map: glowTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        sizeAttenuation: true,
    });
    const corePoints = new THREE.Points(coreGeometry, coreMaterial);
    corePoints.frustumCulled = false;
    corePoints.renderOrder = 4;
    scene.add(corePoints);

    const trails: TrailRing[] = [];
    for (let index = 0; index < ELECTRON_COUNT; index += 1) {
        trails.push(makeTrailRing());
    }
    const trailPositions = new Float32Array(TRAIL_POINT_CAPACITY * 3);
    const trailColors = new Float32Array(TRAIL_POINT_CAPACITY * 3);
    const trailGeometry = new THREE.BufferGeometry();
    const trailPositionAttr = new THREE.BufferAttribute(trailPositions, 3);
    trailPositionAttr.setUsage(THREE.DynamicDrawUsage);
    const trailColorAttr = new THREE.BufferAttribute(trailColors, 3);
    trailColorAttr.setUsage(THREE.DynamicDrawUsage);
    trailGeometry.setAttribute('position', trailPositionAttr);
    trailGeometry.setAttribute('color', trailColorAttr);
    trailGeometry.setDrawRange(0, 0);
    const trailMaterial = new THREE.PointsMaterial({
        size: 1,
        map: glowTexture,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        sizeAttenuation: true,
    });
    const trailPoints = new THREE.Points(trailGeometry, trailMaterial);
    trailPoints.frustumCulled = false;
    trailPoints.renderOrder = 2;
    scene.add(trailPoints);

    const nucleusGroup = new THREE.Group();
    nucleusGroup.renderOrder = 5;
    const nucleusGeometry = new THREE.SphereGeometry(1, 16, 12);
    const nucleusMaterial = new THREE.MeshBasicMaterial({
        color: 0xdcecff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
    });
    const nucleusMeshes: THREE.Mesh[] = [];
    for (let index = 0; index < ATOM_SPEC.nucleusCount; index += 1) {
        const mesh = new THREE.Mesh(nucleusGeometry, nucleusMaterial);
        mesh.renderOrder = 5;
        nucleusGroup.add(mesh);
        nucleusMeshes.push(mesh);
    }
    scene.add(nucleusGroup);

    const glowMaterial = new THREE.SpriteMaterial({
        map: glowTexture,
        color: new THREE.Color(NUCLEUS_GLOW),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
    });
    const nucleusGlow = new THREE.Sprite(glowMaterial);
    nucleusGlow.renderOrder = 6;
    scene.add(nucleusGlow);

    let viewWidth = 0;
    let viewHeight = 0;
    let worldPerPx = 1;
    let dprValue = 1;
    let lost = false;
    let canvasClean = false;
    let lastPaletteKey = '';

    const applyViewport = (viewport: SessionViewport): void => {
        const width = viewport.width > 0 ? viewport.width : 0;
        const height = viewport.height > 0 ? viewport.height : 0;
        const dpr = clamp(viewport.dpr, 1, RENDER_LIMITS.maxDpr);
        if (width === 0 || height === 0) {
            return;
        }
        if (width !== viewWidth || height !== viewHeight || dpr !== dprValue) {
            viewWidth = width;
            viewHeight = height;
            dprValue = dpr;
            renderer.setPixelRatio(dpr);
            renderer.setSize(width, height, false);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        }
        const visibleHeight = 2 * ATOM_SPEC.cameraZ * Math.tan((ATOM_SPEC.fovDeg * Math.PI) / 360);
        worldPerPx = visibleHeight / height;
    };

    const toWorldX = (x: number): number => (x - viewWidth / 2) * worldPerPx;
    const toWorldY = (y: number): number => (viewHeight / 2 - y) * worldPerPx;

    const onContextLost = (event: Event): void => {
        event.preventDefault();
        lost = true;
        reportUnavailable('konteks webgl hilang');
    };
    const onContextRestored = (): void => {
        lost = false;
        canvasClean = false;
    };
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    canvas.addEventListener('webglcontextrestored', onContextRestored, false);

    const setOpacity = (opacity: number): void => {
        for (const orbit of orbits) {
            orbit.material.opacity = opacity * 0.55;
            orbit.material.visible = opacity > 0.002;
        }
        electronMaterial.opacity = opacity;
        coreMaterial.opacity = opacity;
        trailMaterial.opacity = opacity;
        nucleusMaterial.opacity = opacity;
        glowMaterial.opacity = opacity * 0.5;
        orbitGroup.visible = opacity > 0.002;
        electronPoints.visible = opacity > 0.002;
        corePoints.visible = opacity > 0.002;
        trailPoints.visible = opacity > 0.002;
        nucleusGroup.visible = opacity > 0.002;
        nucleusGlow.visible = opacity > 0.002;
    };

    const resetTrails = (): void => {
        for (const trail of trails) {
            trail.head = 0;
            trail.size = 0;
        }
        trailGeometry.setDrawRange(0, 0);
    };

    const pushTrail = (ring: TrailRing, x: number, y: number, timeMs: number): void => {
        if (ring.size > 0) {
            const last = (ring.head - 1 + TRAIL_CAPACITY) % TRAIL_CAPACITY;
            if (ring.times[last] === timeMs) {
                ring.xyz[last * 3] = x;
                ring.xyz[last * 3 + 1] = y;
                return;
            }
        }
        const slot = ring.head;
        ring.xyz[slot * 3] = x;
        ring.xyz[slot * 3 + 1] = y;
        ring.xyz[slot * 3 + 2] = 0;
        ring.times[slot] = timeMs;
        ring.head = (ring.head + 1) % TRAIL_CAPACITY;
        if (ring.size < TRAIL_CAPACITY) {
            ring.size += 1;
        }
    };

    const updateOrbits = (frame: RenderFrame): void => {
        const perOrbit = frame.atom.samplesPerOrbit;
        for (const orbit of orbits) {
            orbit.count = 0;
            orbit.geometry.setDrawRange(0, 0);
        }
        if (perOrbit <= 0) {
            return;
        }
        for (const sample of frame.atom.samples) {
            const orbit = orbits[sample.orbitIndex];
            if (orbit === undefined) {
                continue;
            }
            const slot = clamp(Math.round(sample.t * perOrbit), 0, perOrbit - 1);
            if (slot >= ORBIT_CAPACITY) {
                continue;
            }
            orbit.points[slot * 3] = toWorldX(sample.point.x);
            orbit.points[slot * 3 + 1] = toWorldY(sample.point.y);
            orbit.points[slot * 3 + 2] = 0;
            if (slot + 1 > orbit.count) {
                orbit.count = slot + 1;
            }
        }
        for (const orbit of orbits) {
            orbit.geometry.setDrawRange(0, orbit.count);
            const attribute = orbit.geometry.getAttribute('position');
            if (attribute instanceof THREE.BufferAttribute) {
                attribute.needsUpdate = true;
            }
        }
    };

    const updateElectrons = (frame: RenderFrame, timeMs: number): void => {
        const count = Math.min(ELECTRON_COUNT, frame.atom.electrons.length);
        for (let index = 0; index < ELECTRON_COUNT; index += 1) {
            const offset = index * 3;
            if (index >= count) {
                electronPositions[offset] = 0;
                electronPositions[offset + 1] = 0;
                electronPositions[offset + 2] = 0;
                corePositions[offset] = 0;
                corePositions[offset + 1] = 0;
                corePositions[offset + 2] = 0;
                continue;
            }
            const electron = frame.atom.electrons[index];
            const worldX = toWorldX(electron.point.x);
            const worldY = toWorldY(electron.point.y);
            electronPositions[offset] = worldX;
            electronPositions[offset + 1] = worldY;
            electronPositions[offset + 2] = 0;
            corePositions[offset] = worldX;
            corePositions[offset + 1] = worldY;
            corePositions[offset + 2] = 0;

            const orbit = frame.atom.orbits[electron.orbitIndex];
            const paletteIndex = orbit === undefined ? 0 : pathIdToIndex(orbit.pathId);
            const color = orbitColors[paletteIndex] ?? orbitColors[0];
            electronColors[offset] = color.r;
            electronColors[offset + 1] = color.g;
            electronColors[offset + 2] = color.b;

            const ring = trails[index];
            if (ring !== undefined) {
                pushTrail(ring, electron.point.x, electron.point.y, timeMs);
            }
        }
        electronGeometry.setDrawRange(0, count);
        coreGeometry.setDrawRange(0, count);
        electronPositionAttr.needsUpdate = true;
        electronColorAttr.needsUpdate = true;
        corePositionAttr.needsUpdate = true;
    };

    const updateTrails = (frame: RenderFrame, timeMs: number): void => {
        let cursor = 0;
        for (let index = 0; index < trails.length; index += 1) {
            const ring = trails[index];
            if (ring === undefined || ring.size === 0) {
                continue;
            }
            const electron = frame.atom.electrons[index];
            const orbit = electron === undefined ? undefined : frame.atom.orbits[electron.orbitIndex];
            const paletteIndex = orbit === undefined ? 0 : pathIdToIndex(orbit.pathId);
            const color = orbitColors[paletteIndex] ?? orbitColors[0];
            const oldest = (ring.head - ring.size + TRAIL_CAPACITY) % TRAIL_CAPACITY;
            for (let step = 0; step < ring.size; step += 1) {
                const slot = (oldest + step) % TRAIL_CAPACITY;
                const age = timeMs - ring.times[slot];
                if (age < 0 || age > TRAIL_MS || cursor >= TRAIL_POINT_CAPACITY) {
                    continue;
                }
                const fade = Math.pow(1 - age / TRAIL_MS, 1.6) * 0.85;
                const target = cursor * 3;
                trailPositions[target] = toWorldX(ring.xyz[slot * 3]);
                trailPositions[target + 1] = toWorldY(ring.xyz[slot * 3 + 1]);
                trailPositions[target + 2] = 0;
                trailColors[target] = color.r * fade;
                trailColors[target + 1] = color.g * fade;
                trailColors[target + 2] = color.b * fade;
                cursor += 1;
            }
        }
        trailGeometry.setDrawRange(0, cursor);
        trailPositionAttr.needsUpdate = true;
        trailColorAttr.needsUpdate = true;
    };

    const updateNucleus = (frame: RenderFrame, timeMs: number): void => {
        const metrics = frame.atom.metrics;
        const glowStrength = clamp(frame.atom.nucleusGlow, 0, 1);
        const span = clamp(metrics.spanRatio, 0, 1);
        const nucleusRadiusPx = clamp(
            metrics.radiusPx * (0.06 + 0.035 * glowStrength),
            1.4,
            10,
        );
        const nucleusWorld = nucleusRadiusPx * worldPerPx;
        const centerX = toWorldX(metrics.center.x);
        const centerY = toWorldY(metrics.center.y);
        const cluster = metrics.radiusPx * (0.14 + 0.05 * span) * worldPerPx;
        const seconds = timeMs / 1000;
        const pulse = frame.visual.fxMode === 'complex'
            ? 1 + 0.12 * Math.sin(seconds * 3.4)
            : 1;

        for (let index = 0; index < nucleusMeshes.length; index += 1) {
            const mesh = nucleusMeshes[index];
            const offset = NUCLEUS_OFFSETS[index % NUCLEUS_OFFSETS.length];
            const wobble = 1 + 0.08 * Math.sin(seconds * 2.3 + index * 1.7);
            mesh.position.set(
                centerX + offset[0] * cluster * wobble,
                centerY + offset[1] * cluster * wobble,
                offset[2] * cluster * wobble,
            );
            mesh.scale.setScalar(
                nucleusWorld * (index % 3 === 0 ? 1.12 : 0.92) * pulse,
            );
        }

        const glowSize = metrics.radiusPx * (0.9 + 0.8 * glowStrength) * worldPerPx * pulse;
        nucleusGlow.position.set(centerX, centerY, 0);
        nucleusGlow.scale.set(Math.max(glowSize, 0.0001), Math.max(glowSize, 0.0001), 1);
    };

    const updatePalette = (frame: RenderFrame): void => {
        const paletteKey = frame.visual.palette.join(',');
        if (paletteKey === lastPaletteKey) {
            return;
        }
        lastPaletteKey = paletteKey;
        for (let index = 0; index < PATH_IDS.length; index += 1) {
            const color = orbitColors[index];
            if (color !== undefined) {
                color.set(frame.visual.palette[index]);
            }
        }
        for (let index = 0; index < orbits.length; index += 1) {
            const orbit = orbits[index];
            const color = orbitColors[index];
            if (color !== undefined) {
                orbit.material.color.copy(color);
            }
        }
    };

    const resize = (viewport: SessionViewport): void => {
        applyViewport(viewport);
    };

    const render = (frame: RenderFrame): void => {
        if (lost) {
            return;
        }
        const viewport = frame.viewport;
        if (viewport.width <= 0 || viewport.height <= 0) {
            if (!canvasClean) {
                renderer.clear();
                setOpacity(0);
                resetTrails();
                canvasClean = true;
            }
            return;
        }
        applyViewport(viewport);

        const eased = smoothstep(clamp(frame.atom.progress, 0, 1));
        if (!frame.atom.active || eased <= 0.002) {
            if (!canvasClean) {
                renderer.clear();
                setOpacity(0);
                resetTrails();
                canvasClean = true;
            }
            return;
        }

        canvasClean = false;
        updatePalette(frame);
        const timeMs = frame.clock.timeMs;
        const metrics = frame.atom.metrics;
        const complex = frame.visual.fxMode === 'complex';
        const span = clamp(metrics.spanRatio, 0, 1);
        const electronPx = clamp(
            metrics.radiusPx * (0.08 + 0.03 * span),
            2.4,
            11,
        );
        electronMaterial.size = electronPx * (complex ? 1.18 : 1) * worldPerPx;
        coreMaterial.size = electronPx * 0.42 * worldPerPx;
        trailMaterial.size = electronPx * 0.5 * worldPerPx;

        updateOrbits(frame);
        updateElectrons(frame, timeMs);
        updateTrails(frame, timeMs);
        updateNucleus(frame, timeMs);
        setOpacity(eased);

        const glowStrength = clamp(frame.atom.nucleusGlow, 0, 1);
        const fieldPulse = complex
            ? 0.82 + 0.18 * Math.sin(timeMs / 150)
            : 1;
        glowMaterial.opacity = eased * (0.28 + 0.62 * glowStrength) * fieldPulse;
        nucleusMaterial.opacity = eased * (0.5 + 0.5 * glowStrength);
        if (complex) {
            for (const orbit of orbits) {
                orbit.material.opacity = eased * 0.55 * fieldPulse;
            }
            electronMaterial.opacity = eased * (0.9 + 0.1 * fieldPulse);
        }

        renderer.render(scene, camera);
    };

    const clear = (): void => {
        renderer.clear();
        setOpacity(0);
        resetTrails();
        canvasClean = true;
    };

    const dispose = (): void => {
        canvas.removeEventListener('webglcontextlost', onContextLost, false);
        canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
        for (const orbit of orbits) {
            orbit.geometry.dispose();
            orbit.material.dispose();
        }
        electronGeometry.dispose();
        electronMaterial.dispose();
        coreGeometry.dispose();
        coreMaterial.dispose();
        trailGeometry.dispose();
        trailMaterial.dispose();
        nucleusGeometry.dispose();
        nucleusMaterial.dispose();
        glowMaterial.dispose();
        if (glowTexture !== null) {
            glowTexture.dispose();
        }
        renderer.dispose();
        canvas.width = 0;
        canvas.height = 0;
        resetTrails();
    };

    return { resize, render, clear, dispose };
};
