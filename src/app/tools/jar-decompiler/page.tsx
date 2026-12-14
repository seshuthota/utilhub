'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Coffee, Download, FileCode, FileText, Search, ShieldCheck, Square, Upload } from 'lucide-react';

import CodeMirrorEditor from '@/components/common/CodeMirrorEditor';
import { useToast } from '@/components/Toast';
import { downloadFile } from '@/utils/download';
import { ACCEPTED_EXTENSIONS, isAcceptedFile } from '@/utils/jarDecompiler';

import styles from './page.module.css';

interface OutputFile {
    path: string;
    kind: 'source' | 'resource';
    size: number;
}

interface DecompileResult {
    zip: Uint8Array;
    files: OutputFile[];
    sources: Record<string, string>;
    stats: {
        classes: number;
        sourceFiles: number;
        resources: number;
        failed: { name: string; error: string }[];
        errors: string[];
    };
}

const MAX_LISTED = 1000;

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function baseName(files: File[]): string {
    if (files.length !== 1) return 'decompiled';
    return files[0].name.replace(/\.[^.]+$/, '') || 'decompiled';
}

export default function JarDecompilerTool() {
    const { showToast } = useToast();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const workerRef = useRef<Worker | null>(null);

    const [inputName, setInputName] = useState('');
    const [outputName, setOutputName] = useState('decompiled');
    const [includeResources, setIncludeResources] = useState(true);
    const [isDragging, setIsDragging] = useState(false);
    const [running, setRunning] = useState(false);
    const [status, setStatus] = useState('');
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const [result, setResult] = useState<DecompileResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [filter, setFilter] = useState('');
    const [elapsed, setElapsed] = useState(0);

    const stopWorker = useCallback(() => {
        workerRef.current?.terminate();
        workerRef.current = null;
    }, []);

    useEffect(() => stopWorker, [stopWorker]);

    const run = useCallback(async (files: File[]) => {
        const accepted = files.filter((f) => isAcceptedFile(f.name));
        if (accepted.length === 0) {
            showToast(`Choose a ${ACCEPTED_EXTENSIONS.join(', ')} file`, 'error');
            return;
        }
        stopWorker();
        setResult(null);
        setError(null);
        setSelected(null);
        setFilter('');
        setProgress(null);
        setRunning(true);
        setStatus('Reading file…');
        setInputName(accepted.length === 1 ? accepted[0].name : `${accepted.length} files`);
        setOutputName(baseName(accepted));

        const payload = await Promise.all(
            accepted.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
        );
        const started = performance.now();
        const worker = new Worker(new URL('../../../workers/jarDecompiler.worker.js', import.meta.url));
        workerRef.current = worker;

        worker.onmessage = (e: MessageEvent) => {
            const msg = e.data;
            if (msg.type === 'status') setStatus(msg.message);
            else if (msg.type === 'progress') {
                setStatus('Decompiling…');
                setProgress({ done: msg.done, total: msg.total });
            } else if (msg.type === 'done') {
                const res = msg.result as DecompileResult;
                setResult(res);
                setElapsed(performance.now() - started);
                setSelected(res.files.find((f) => f.kind === 'source')?.path ?? null);
                setRunning(false);
                stopWorker();
                showToast(`Decompiled ${res.stats.sourceFiles} source files`, 'success');
            } else if (msg.type === 'error') {
                setError(msg.message);
                setRunning(false);
                stopWorker();
            }
        };
        worker.onerror = (e) => {
            setError(e.message || 'The decompiler crashed');
            setRunning(false);
            stopWorker();
        };
        worker.postMessage({ files: payload, includeResources }, payload.map((p) => p.bytes.buffer));
    }, [includeResources, showToast, stopWorker]);

    const cancel = () => {
        stopWorker();
        setRunning(false);
        setStatus('');
        setProgress(null);
        showToast('Cancelled', 'info');
    };

    const onDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
        if (!running) run(Array.from(e.dataTransfer.files));
    };

    const onSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (files.length) run(files);
    };

    const downloadZip = () => {
        if (!result) return;
        const bytes = result.zip;
        const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: 'application/zip' });
        downloadFile(blob, `${outputName}-sources.zip`);
    };

    const downloadSelected = () => {
        if (!selected || !result) return;
        const code = result.sources[selected.replace(/\.java$/, '')];
        if (code !== undefined) downloadFile(code, selected.split('/').pop() || 'Source.java', 'text/x-java');
    };

    const visibleFiles = useMemo(() => {
        if (!result) return [];
        const q = filter.trim().toLowerCase();
        return q ? result.files.filter((f) => f.path.toLowerCase().includes(q)) : result.files;
    }, [result, filter]);

    const selectedCode = selected && result ? result.sources[selected.replace(/\.java$/, '')] : undefined;
    const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

    return (
        <div className={styles.container}>
            <header className={styles.header}>
                <h1 className={styles.title}>
                    <Coffee size={22} /> JAR Decompiler
                    <span className={styles.localBadge} title="Your file is decompiled in this browser tab and never uploaded">
                        <ShieldCheck size={12} /> Runs locally
                    </span>
                </h1>
                <div className={styles.actions}>
                    <label className={styles.checkbox}>
                        <input
                            type="checkbox"
                            checked={includeResources}
                            onChange={(e) => setIncludeResources(e.target.checked)}
                            disabled={running}
                        />
                        Include resources
                    </label>
                    <button className={styles.button} onClick={() => fileInputRef.current?.click()} disabled={running}>
                        <Upload size={16} /> Open file
                    </button>
                    <button className={styles.primaryBtn} onClick={downloadZip} disabled={!result}>
                        <Download size={16} /> Download sources (.zip)
                    </button>
                </div>
            </header>

            <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_EXTENSIONS.join(',')}
                multiple
                onChange={onSelect}
                className={styles.hiddenInput}
                data-testid="jar-input"
            />

            {!result && (
                <div
                    className={`${styles.dropZone} ${isDragging ? styles.dropZoneActive : ''}`}
                    onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={onDrop}
                    onClick={() => !running && fileInputRef.current?.click()}
                >
                    {running ? (
                        <div className={styles.progressBox} onClick={(e) => e.stopPropagation()}>
                            <p className={styles.statusLine}>
                                {status} {inputName && <span className={styles.muted}>{inputName}</span>}
                            </p>
                            <div className={styles.progressTrack}>
                                <div className={styles.progressBar} style={{ width: `${progress ? pct : 5}%` }} />
                            </div>
                            {progress && <p className={styles.muted}>{progress.done} / {progress.total} classes</p>}
                            <button className={styles.button} onClick={cancel}>
                                <Square size={14} /> Cancel
                            </button>
                        </div>
                    ) : (
                        <div className={styles.dropContent}>
                            <Upload size={32} />
                            <p><strong>Drop a .jar here</strong> or click to choose</p>
                            <p className={styles.muted}>
                                Also .war, .ear, .zip or loose .class files. Decompiled in your browser with
                                Vineflower; the file is never uploaded.
                            </p>
                        </div>
                    )}
                </div>
            )}

            {error && <div className={styles.error}>Decompile failed: {error}</div>}

            {result && (
                <>
                    <div className={styles.summary}>
                        <span><strong>{inputName}</strong></span>
                        <span>{result.stats.classes} classes</span>
                        <span>{result.stats.sourceFiles} .java files</span>
                        {includeResources && <span>{result.stats.resources} resources</span>}
                        <span>{(elapsed / 1000).toFixed(1)}s</span>
                        {result.stats.failed.length > 0 && (
                            <span className={styles.warn}>{result.stats.failed.length} failed (see DECOMPILE_ERRORS.txt)</span>
                        )}
                        <button className={styles.linkBtn} onClick={() => { setResult(null); setInputName(''); }}>
                            Decompile another file
                        </button>
                    </div>

                    <div className={styles.workspace}>
                        <aside className={styles.sidebar}>
                            <div className={styles.search}>
                                <Search size={14} />
                                <input
                                    value={filter}
                                    onChange={(e) => setFilter(e.target.value)}
                                    placeholder="Filter files…"
                                    aria-label="Filter files"
                                />
                            </div>
                            <ul className={styles.fileList}>
                                {visibleFiles.slice(0, MAX_LISTED).map((f) => (
                                    <li key={f.path}>
                                        <button
                                            className={`${styles.fileItem} ${selected === f.path ? styles.fileItemActive : ''}`}
                                            onClick={() => f.kind === 'source' && setSelected(f.path)}
                                            disabled={f.kind !== 'source'}
                                            title={f.path}
                                        >
                                            {f.kind === 'source' ? <FileCode size={14} /> : <FileText size={14} />}
                                            <span className={styles.filePath}>{f.path}</span>
                                            <span className={styles.fileSize}>{formatBytes(f.size)}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                            {visibleFiles.length > MAX_LISTED && (
                                <p className={styles.muted}>
                                    Showing {MAX_LISTED} of {visibleFiles.length}. Filter to find others; the zip has them all.
                                </p>
                            )}
                        </aside>

                        <section className={styles.preview}>
                            <div className={styles.previewHeader}>
                                <span className={styles.filePath}>{selected ?? 'No source selected'}</span>
                                <button className={styles.button} onClick={downloadSelected} disabled={!selectedCode}>
                                    <Download size={14} /> .java
                                </button>
                            </div>
                            <div className={styles.editor}>
                                <CodeMirrorEditor value={selectedCode ?? ''} language="java" readOnly height="100%" />
                            </div>
                        </section>
                    </div>
                </>
            )}
        </div>
    );
}
