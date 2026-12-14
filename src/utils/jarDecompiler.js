// Turns a .jar/.war/.ear/.zip (or loose .class files) into a zip of Java sources.
// Pure logic: the decompiler is injected, so this runs in the browser worker and in tests.
import JSZip from 'jszip';

// Prefixes that hold compiled classes in WAR and Spring Boot archives.
const CLASS_ROOTS = ['WEB-INF/classes/', 'BOOT-INF/classes/'];

export const ACCEPTED_EXTENSIONS = ['.jar', '.war', '.ear', '.zip', '.class'];

export function isAcceptedFile(name) {
    const lower = name.toLowerCase();
    return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Maps an archive entry path to a JVM internal class name, or null if it is not a class to decompile. */
export function classEntryToName(path) {
    if (!path.endsWith('.class')) return null;
    // Multi-release variants duplicate the base classes; decompile the base version only.
    if (path.startsWith('META-INF/versions/')) return null;
    let name = path.slice(0, -'.class'.length);
    const root = CLASS_ROOTS.find((r) => name.startsWith(r));
    if (root) name = name.slice(root.length);
    return name;
}

/** Reads the class name stored inside a .class file's constant pool (for loose uploads). */
export function readClassName(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0) !== 0xcafebabe) throw new Error('Not a Java class file');
    const count = view.getUint16(8);
    const utf8 = new Map();
    const classRefs = new Map();
    let pos = 10;
    for (let i = 1; i < count; i++) {
        const tag = view.getUint8(pos++);
        switch (tag) {
            case 1: { // Utf8
                const len = view.getUint16(pos);
                utf8.set(i, new TextDecoder().decode(bytes.subarray(pos + 2, pos + 2 + len)));
                pos += 2 + len;
                break;
            }
            case 7: classRefs.set(i, view.getUint16(pos)); pos += 2; break; // Class
            case 8: case 16: case 19: case 20: pos += 2; break; // String, MethodType, Module, Package
            case 15: pos += 3; break; // MethodHandle
            case 3: case 4: case 9: case 10: case 11: case 12: case 17: case 18: pos += 4; break;
            case 5: case 6: pos += 8; i++; break; // Long, Double take two slots
            default: throw new Error(`Unknown constant pool tag ${tag}`);
        }
    }
    const thisClass = view.getUint16(pos + 2);
    const name = utf8.get(classRefs.get(thisClass));
    if (!name) throw new Error('Could not read class name');
    return name;
}

/**
 * Splits input files into classes (internal name -> bytes) and resources (path -> bytes).
 * @param {{ name: string, bytes: Uint8Array }[]} files
 */
export async function collectEntries(files) {
    const classes = new Map();
    const resources = new Map();
    for (const file of files) {
        if (file.name.toLowerCase().endsWith('.class')) {
            classes.set(readClassName(file.bytes), file.bytes);
            continue;
        }
        const zip = await JSZip.loadAsync(file.bytes);
        for (const entry of Object.values(zip.files)) {
            if (entry.dir) continue;
            const bytes = await entry.async('uint8array');
            const className = classEntryToName(entry.name);
            if (className) classes.set(className, bytes);
            else if (!entry.name.endsWith('.class')) resources.set(entry.name, bytes);
        }
    }
    return { classes, resources };
}

/**
 * Decompiles every class. Vineflower merges nested/anonymous classes into their outer
 * class and keys its result by the outer class's internal name.
 * @param {Map<string, Uint8Array>} classes
 * @param {(names: string[], config: object) => Promise<Record<string, string>>} decompile
 */
export async function decompileClasses(classes, decompile, { onProgress = () => { } } = {}) {
    const names = [...classes.keys()];
    const total = names.length;
    let done = 0;
    const errors = [];
    const config = {
        source: async (name) => classes.get(name) ?? null,
        options: { 'banner': '// Decompiled locally with Vineflower\n' },
        logger: {
            writeMessage: (level, message) => {
                if (level === 'error') errors.push(message);
            },
            startWriteClass: () => {
                done = Math.min(done + 1, total);
                onProgress(done, total);
            },
        },
    };

    try {
        const sources = await decompile(names, config);
        return { sources, errors, failed: [] };
    } catch (err) {
        // One bad class can abort the batch: retry each top-level class on its own.
        const sources = {};
        const failed = [];
        const topLevel = names.filter((n) => !isNestedName(n, classes));
        done = 0;
        for (const name of topLevel) {
            const group = names.filter((n) => n === name || n.startsWith(`${name}$`));
            try {
                Object.assign(sources, await decompile(group, config));
            } catch (e) {
                failed.push({ name, error: e instanceof Error ? e.message : String(e) });
            }
        }
        errors.push(`Batch decompile failed (${err instanceof Error ? err.message : err}); retried per class.`);
        return { sources, errors, failed };
    }
}

function isNestedName(name, classes) {
    const i = name.lastIndexOf('$');
    return i > 0 && classes.has(name.slice(0, i));
}

/** Builds the output zip and a file listing for the UI. */
export async function buildSourceZip({ sources, resources, failed = [], includeResources = true }) {
    const zip = new JSZip();
    const files = [];
    for (const [name, code] of Object.entries(sources).sort(([a], [b]) => a.localeCompare(b))) {
        const path = `${name}.java`;
        zip.file(path, code);
        files.push({ path, kind: 'source', size: code.length });
    }
    if (includeResources) {
        for (const [path, bytes] of [...resources].sort(([a], [b]) => a.localeCompare(b))) {
            zip.file(path, bytes);
            files.push({ path, kind: 'resource', size: bytes.byteLength });
        }
    }
    if (failed.length) {
        zip.file('DECOMPILE_ERRORS.txt', failed.map((f) => `${f.name}: ${f.error}`).join('\n') + '\n');
    }
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    return { data, files };
}

/** Full pipeline: input files -> zip of sources. */
export async function decompileArchive(files, decompile, { includeResources = true, onProgress } = {}) {
    const { classes, resources } = await collectEntries(files);
    if (classes.size === 0) throw new Error('No .class files found in the upload');
    const { sources, errors, failed } = await decompileClasses(classes, decompile, { onProgress });
    const { data, files: listing } = await buildSourceZip({ sources, resources, failed, includeResources });
    return {
        zip: data,
        files: listing,
        sources,
        stats: {
            classes: classes.size,
            sourceFiles: Object.keys(sources).length,
            resources: includeResources ? resources.size : 0,
            failed,
            errors,
        },
    };
}
