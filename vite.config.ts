import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    envDir: false,
    publicDir: 'public',
    clearScreen: false,
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        target: 'es2022',
        sourcemap: false,
        assetsDir: 'assets',
        chunkSizeWarningLimit: 4096,
    },
    server: {
        host: '127.0.0.1',
        port: 5173,
        strictPort: true,
    },
    preview: {
        host: '127.0.0.1',
        port: 4173,
        strictPort: true,
    },
});
