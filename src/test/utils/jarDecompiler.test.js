import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
    classEntryToName,
    readClassName,
    collectEntries,
    decompileArchive,
    isAcceptedFile,
} from '@/utils/jarDecompiler';

const fixture = new Uint8Array(readFileSync(path.join(__dirname, '../fixtures/sample-app.jar')));

describe('jarDecompiler helpers', () => {
    it('maps archive entries to class names', () => {
        expect(classEntryToName('com/acme/App.class')).toBe('com/acme/App');
        expect(classEntryToName('WEB-INF/classes/com/x/Y.class')).toBe('com/x/Y');
        expect(classEntryToName('BOOT-INF/classes/com/x/Y$Z.class')).toBe('com/x/Y$Z');
        expect(classEntryToName('META-INF/versions/11/com/x/Y.class')).toBeNull();
        expect(classEntryToName('app.properties')).toBeNull();
    });

    it('accepts archive and class extensions only', () => {
        expect(isAcceptedFile('lib.JAR')).toBe(true);
        expect(isAcceptedFile('Foo.class')).toBe(true);
        expect(isAcceptedFile('notes.txt')).toBe(false);
    });

    it('reads the class name from class file bytes', async () => {
        const zip = await JSZip.loadAsync(fixture);
        const bytes = await zip.file('com/acme/App$Inner.class').async('uint8array');
        expect(readClassName(bytes)).toBe('com/acme/App$Inner');
        expect(() => readClassName(new Uint8Array(16))).toThrow(/Not a Java class/);
    });

    it('splits classes from resources', async () => {
        const { classes, resources } = await collectEntries([{ name: 'app.jar', bytes: fixture }]);
        expect([...classes.keys()].sort()).toEqual([
            'com/acme/App', 'com/acme/App$1', 'com/acme/App$Inner', 'com/acme/App$Mode',
            'com/acme/App$NonStatic', 'com/acme/util/Strings',
        ]);
        expect([...resources.keys()].sort()).toEqual(['META-INF/MANIFEST.MF', 'app.properties']);
    });
});

describe('decompileArchive with Vineflower', () => {
    it('produces a zip of Java sources with nested classes merged', async () => {
        const { decompile } = await import('@run-slicer/vf');
        const progress = [];
        const result = await decompileArchive([{ name: 'app.jar', bytes: fixture }], decompile, {
            onProgress: (done, total) => progress.push([done, total]),
        });

        expect(result.stats.classes).toBe(6);
        expect(Object.keys(result.sources).sort()).toEqual(['com/acme/App', 'com/acme/util/Strings']);
        const app = result.sources['com/acme/App'];
        expect(app).toContain('package com.acme;');
        expect(app).toContain('static class Inner');
        expect(app).toContain('enum Mode');
        expect(app).toContain('new Runnable()');
        expect(progress.at(-1)[0]).toBeLessThanOrEqual(6);

        const out = await JSZip.loadAsync(result.zip);
        expect(Object.keys(out.files).sort()).toEqual([
            'META-INF/', 'META-INF/MANIFEST.MF', 'app.properties', 'com/', 'com/acme/',
            'com/acme/App.java', 'com/acme/util/', 'com/acme/util/Strings.java',
        ]);
        expect(await out.file('app.properties').async('string')).toBe('greeting=hello\n');
    }, 60000);

    it('can leave resources out', async () => {
        const { decompile } = await import('@run-slicer/vf');
        const result = await decompileArchive([{ name: 'app.jar', bytes: fixture }], decompile, { includeResources: false });
        expect(result.files.every((f) => f.kind === 'source')).toBe(true);
    }, 60000);

    it('rejects archives without classes', async () => {
        const zip = new JSZip();
        zip.file('readme.txt', 'hi');
        const bytes = await zip.generateAsync({ type: 'uint8array' });
        await expect(decompileArchive([{ name: 'x.zip', bytes }], async () => ({}))).rejects.toThrow(/No .class files/);
    });
});
