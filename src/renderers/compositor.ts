
import type {
    AtomRenderer,
    CreateCompositor,
    LinesRenderer,
    RenderFrame,
    SessionViewport,
} from '../core/contracts.ts';

export const createCompositor: CreateCompositor = (deps) => {
    const lines: LinesRenderer = deps.lines;
    const atom: AtomRenderer = deps.atom;
    let lastViewport: SessionViewport | null = null;
    let disposed = false;

    const applyResize = (viewport: SessionViewport): void => {
        lines.resize(viewport);
        atom.resize(viewport);
        lastViewport = viewport;
    };

    const viewportChanged = (viewport: SessionViewport): boolean => {
        if (lastViewport === null) {
            return true;
        }
        return (
            lastViewport.width !== viewport.width ||
            lastViewport.height !== viewport.height ||
            lastViewport.dpr !== viewport.dpr ||
            lastViewport.mirror !== viewport.mirror ||
            lastViewport.video.width !== viewport.video.width ||
            lastViewport.video.height !== viewport.video.height
        );
    };

    const resize = (viewport: SessionViewport): void => {
        if (disposed) {
            return;
        }
        applyResize(viewport);
    };

    const render = (frame: RenderFrame): void => {
        if (disposed) {
            return;
        }
        if (viewportChanged(frame.viewport)) {
            applyResize(frame.viewport);
        }
        lines.render(frame);
        atom.render(frame);
    };

    const dispose = (): void => {
        if (disposed) {
            return;
        }
        disposed = true;
        try {
            lines.dispose();
        } finally {
            atom.dispose();
        }
        lastViewport = null;
    };

    return { resize, render, dispose };
};
