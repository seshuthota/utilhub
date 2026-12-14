// Decompiles Java archives off the main thread. Nothing leaves the browser:
// the decompiler (Vineflower compiled to Wasm/JS) is self-hosted in public/vineflower.
import { decompileArchive } from '../utils/jarDecompiler';

let decompilerPromise = null;

function loadDecompiler() {
    if (!decompilerPromise) {
        // Served as a static file, so webpack must not try to bundle it.
        decompilerPromise = import(/* webpackIgnore: true */ '/vineflower/vf.js').then((m) => m.decompile);
    }
    return decompilerPromise;
}

self.onmessage = async (event) => {
    const { files, includeResources } = event.data;
    try {
        self.postMessage({ type: 'status', message: 'Loading decompiler…' });
        const decompile = await loadDecompiler();
        self.postMessage({ type: 'status', message: 'Reading archive…' });
        let lastSent = 0;
        const result = await decompileArchive(files, decompile, {
            includeResources,
            onProgress: (done, total) => {
                const now = Date.now();
                if (done === total || now - lastSent > 100) {
                    lastSent = now;
                    self.postMessage({ type: 'progress', done, total });
                }
            },
        });
        self.postMessage({ type: 'done', result }, [result.zip.buffer]);
    } catch (err) {
        self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
};
