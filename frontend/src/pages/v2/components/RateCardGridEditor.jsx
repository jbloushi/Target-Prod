import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const format3 = (v) => {
    if (v === undefined || v === null || v === '') return '';
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(3) : String(v);
};

const isValidNonNeg = (v) => {
    if (v === undefined || v === null || v === '') return true;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0;
};

const CARRIER_GRID_THEMES = {
    OTE: { header: 'bg-sky-700 text-white', border: 'border-sky-700', weight: 'bg-sky-50 dark:bg-sky-950/30 text-sky-800 dark:text-sky-200' },
    OTE_KW: { header: 'bg-sky-700 text-white', border: 'border-sky-700', weight: 'bg-sky-50 dark:bg-sky-950/30 text-sky-800 dark:text-sky-200' },
    ARAMEX: { header: 'bg-rose-700 text-white', border: 'border-rose-700', weight: 'bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200' },
    DGR: { header: 'bg-amber-400 text-slate-950', border: 'border-amber-500', weight: 'bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200' },
    DGR2: { header: 'bg-amber-400 text-slate-950', border: 'border-amber-500', weight: 'bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200' },
    SMSA: { header: 'bg-violet-700 text-white', border: 'border-violet-700', weight: 'bg-violet-50 dark:bg-violet-950/30 text-violet-800 dark:text-violet-200' },
    FEDEX: { header: 'bg-indigo-700 text-white', border: 'border-indigo-700', weight: 'bg-indigo-50 dark:bg-indigo-950/30 text-indigo-800 dark:text-indigo-200' },
};

const COLUMN_THEMES = [
    { head: 'bg-sky-600/20', cell: 'bg-sky-50/40 dark:bg-sky-950/15' },
    { head: 'bg-emerald-600/20', cell: 'bg-emerald-50/40 dark:bg-emerald-950/15' },
    { head: 'bg-amber-500/20', cell: 'bg-amber-50/40 dark:bg-amber-950/15' },
    { head: 'bg-violet-600/20', cell: 'bg-violet-50/40 dark:bg-violet-950/15' },
    { head: 'bg-rose-600/20', cell: 'bg-rose-50/40 dark:bg-rose-950/15' },
    { head: 'bg-teal-600/20', cell: 'bg-teal-50/40 dark:bg-teal-950/15' },
];

export default function RateCardGridEditor({
    section,
    baselineSection,
    currency = 'KWD',
    canViewCostData = false,
    lang = 'en',
    onChangeSection,
    onApplyZonesToAllSections,
}) {
    const [selection, setSelection] = useState({ r1: 0, c1: 0, r2: 0, c2: 0 });
    const [editingCell, setEditingCell] = useState(null); // { r, c, field: 'price'|'cost', draft: string }
    const [isDragging, setIsDragging] = useState(false);
    const [viewMode, setViewMode] = useState('selling'); // 'selling' | 'cost' | 'split'
    const [showCountriesPanel, setShowCountriesPanel] = useState(false);
    const [genRange, setGenRange] = useState({ from: '0.5', to: '10.0', step: '0.5' });

    const effectiveViewMode = canViewCostData ? viewMode : 'selling';

    // Undo / Redo history stack scoped to current section
    const [history, setHistory] = useState([]);
    const [redoStack, setRedoStack] = useState([]);
    const gridRef = useRef(null);
    const inputRef = useRef(null);

    const rows = useMemo(() => section?.rows || [], [section?.rows]);
    const columns = useMemo(() => section?.columns || [], [section?.columns]);
    const cells = useMemo(() => section?.cells || {}, [section?.cells]);
    const costCells = useMemo(() => section?.costCells || {}, [section?.costCells]);
    const theme = CARRIER_GRID_THEMES[String(section?.carrierCode || '').toUpperCase()] || {
        header: 'bg-slate-800 text-white',
        border: 'border-slate-700',
        weight: 'bg-slate-50 dark:bg-slate-800/40 text-slate-700 dark:text-slate-300',
    };

    useEffect(() => {
        if (editingCell && inputRef.current) {
            inputRef.current.focus();
            inputRef.current.select();
        }
    }, [editingCell]);

    const commitSection = useCallback(
        (nextSection, recordUndo = true) => {
            if (recordUndo && section) {
                setHistory((prev) => [...prev.slice(-39), section]);
                setRedoStack([]);
            }
            onChangeSection(nextSection);
        },
        [onChangeSection, section]
    );

    const handleUndo = useCallback(() => {
        if (history.length === 0) return;
        const prev = history[history.length - 1];
        setHistory((h) => h.slice(0, -1));
        setRedoStack((r) => [...r, section]);
        onChangeSection(prev);
    }, [history, onChangeSection, section]);

    const handleRedo = useCallback(() => {
        if (redoStack.length === 0) return;
        const next = redoStack[redoStack.length - 1];
        setRedoStack((r) => r.slice(0, -1));
        setHistory((h) => [...h, section]);
        onChangeSection(next);
    }, [onChangeSection, redoStack, section]);

    const normBounds = useMemo(() => {
        const minR = Math.min(selection.r1, selection.r2);
        const maxR = Math.max(selection.r1, selection.r2);
        const minC = Math.min(selection.c1, selection.c2);
        const maxC = Math.max(selection.c1, selection.c2);
        return { minR, maxR, minC, maxC };
    }, [selection]);

    const setCellValue = useCallback(
        (rIdx, cIdx, rawVal, field = 'price') => {
            const w = rows[rIdx];
            const col = columns[cIdx];
            if (w === undefined || !col) return;
            const wKey = String(w);
            const mapKey = field === 'cost' ? 'costCells' : 'cells';
            const prevMap = section?.[mapKey] || {};
            const prevRow = prevMap[wKey] || {};

            const trimmed = String(rawVal ?? '').trim();
            let nextVal;
            if (trimmed === '') {
                nextVal = undefined;
            } else {
                const num = Number(trimmed);
                nextVal = Number.isFinite(num) ? Number(num.toFixed(3)) : trimmed;
            }

            const nextRow = { ...prevRow };
            if (nextVal === undefined) {
                delete nextRow[col.key];
            } else {
                nextRow[col.key] = nextVal;
            }

            commitSection({
                ...section,
                [mapKey]: {
                    ...prevMap,
                    [wKey]: nextRow,
                },
            });
        },
        [columns, commitSection, rows, section]
    );

    const clearSelectedCells = useCallback(() => {
        if (rows.length === 0 || columns.length === 0) return;
        const clearSelling = effectiveViewMode !== 'cost';
        const clearCost = effectiveViewMode === 'cost' || effectiveViewMode === 'split';
        const nextCells = clearSelling ? { ...cells } : cells;
        const nextCost = clearCost ? { ...costCells } : costCells;
        for (let r = normBounds.minR; r <= normBounds.maxR; r++) {
            const w = rows[r];
            if (w === undefined) continue;
            const wKey = String(w);
            const rowObj = clearSelling ? { ...(nextCells[wKey] || {}) } : null;
            const costObj = clearCost ? { ...(nextCost[wKey] || {}) } : null;
            for (let c = normBounds.minC; c <= normBounds.maxC; c++) {
                const col = columns[c];
                if (!col) continue;
                if (rowObj) delete rowObj[col.key];
                if (costObj) delete costObj[col.key];
            }
            if (rowObj) nextCells[wKey] = rowObj;
            if (costObj) nextCost[wKey] = costObj;
        }
        commitSection({ ...section, cells: nextCells, costCells: nextCost });
    }, [cells, columns, commitSection, costCells, effectiveViewMode, normBounds, rows, section]);

    const handleCopy = useCallback(
        async (e) => {
            if (editingCell) return;
            const sourceMap = effectiveViewMode === 'cost' ? costCells : cells;
            const lines = [];
            for (let r = normBounds.minR; r <= normBounds.maxR; r++) {
                const wKey = String(rows[r]);
                const rowVals = [];
                for (let c = normBounds.minC; c <= normBounds.maxC; c++) {
                    const col = columns[c];
                    const val = col ? sourceMap[wKey]?.[col.key] : '';
                    rowVals.push(val !== undefined && val !== null ? format3(val) : '');
                }
                lines.push(rowVals.join('\t'));
            }
            const tsv = lines.join('\n');
            if (e?.clipboardData) {
                e.preventDefault();
                e.clipboardData.setData('text/plain', tsv);
            } else if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(tsv).catch(() => {});
            }
        },
        [cells, columns, costCells, editingCell, effectiveViewMode, normBounds, rows]
    );

    const handlePaste = useCallback(
        (e) => {
            if (editingCell) return;
            const text = e?.clipboardData?.getData('text/plain');
            if (!text) return;
            e.preventDefault();

            const pastedRows = text
                .replace(/\r\n/g, '\n')
                .replace(/\r/g, '\n')
                .split('\n')
                .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''));

            if (pastedRows.length === 0) return;

            const targetKey = effectiveViewMode === 'cost' ? 'costCells' : 'cells';
            const startR = normBounds.minR;
            const startC = normBounds.minC;
            const nextMap = { ...(effectiveViewMode === 'cost' ? costCells : cells) };

            pastedRows.forEach((line, dr) => {
                const r = startR + dr;
                if (r >= rows.length) return;
                const wKey = String(rows[r]);
                const rowObj = { ...(nextMap[wKey] || {}) };
                const vals = line.split('\t');
                vals.forEach((raw, dc) => {
                    const c = startC + dc;
                    if (c >= columns.length) return;
                    const col = columns[c];
                    const clean = raw.trim();
                    if (clean === '') {
                        delete rowObj[col.key];
                    } else {
                        const num = Number(clean);
                        rowObj[col.key] = Number.isFinite(num) ? Number(num.toFixed(3)) : clean;
                    }
                });
                nextMap[wKey] = rowObj;
            });

            commitSection({ ...section, [targetKey]: nextMap });
        },
        [cells, columns, commitSection, costCells, editingCell, effectiveViewMode, normBounds, rows, section]
    );

    const moveSelection = useCallback(
        (dr, dc, extend = false) => {
            if (rows.length === 0 || columns.length === 0) return;
            setSelection((prev) => {
                const nextR = Math.max(0, Math.min(rows.length - 1, (extend ? prev.r2 : prev.r1) + dr));
                const nextC = Math.max(0, Math.min(columns.length - 1, (extend ? prev.c2 : prev.c1) + dc));
                if (extend) return { ...prev, r2: nextR, c2: nextC };
                return { r1: nextR, c1: nextC, r2: nextR, c2: nextC };
            });
        },
        [columns.length, rows.length]
    );

    const handleGridKeyDown = useCallback(
        (e) => {
            if (editingCell) return;
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) handleRedo();
                else handleUndo();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                handleRedo();
                return;
            }
            if (e.key === 'ArrowUp') { e.preventDefault(); moveSelection(-1, 0, e.shiftKey); return; }
            if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection(1, 0, e.shiftKey); return; }
            if (e.key === 'ArrowLeft') { e.preventDefault(); moveSelection(0, -1, e.shiftKey); return; }
            if (e.key === 'ArrowRight') { e.preventDefault(); moveSelection(0, 1, e.shiftKey); return; }
            if (e.key === 'Tab') { e.preventDefault(); moveSelection(0, e.shiftKey ? -1 : 1, false); return; }
            if (e.key === 'Enter') {
                e.preventDefault();
                const r = selection.r1;
                const c = selection.c1;
                const field = effectiveViewMode === 'cost' ? 'cost' : 'price';
                const sourceMap = field === 'cost' ? costCells : cells;
                const val = sourceMap[String(rows[r])]?.[columns[c]?.key];
                setEditingCell({ r, c, field, draft: val !== undefined ? String(val) : '' });
                return;
            }
            if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                clearSelectedCells();
                return;
            }
            if (/^[0-9.]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                const field = effectiveViewMode === 'cost' ? 'cost' : 'price';
                setEditingCell({ r: selection.r1, c: selection.c1, field, draft: e.key });
            }
        },
        [cells, clearSelectedCells, columns, costCells, editingCell, effectiveViewMode, handleRedo, handleUndo, moveSelection, rows, selection]
    );

    useEffect(() => {
        const onMouseUp = () => setIsDragging(false);
        window.addEventListener('mouseup', onMouseUp);
        return () => window.removeEventListener('mouseup', onMouseUp);
    }, []);

    const handleGenerateWeights = () => {
        const from = Number(genRange.from);
        const to = Number(genRange.to);
        const step = Number(genRange.step);
        if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(step) || from <= 0 || step <= 0 || to < from) {
            return;
        }
        const generated = [];
        for (let w = from; w <= to + 1e-6 && generated.length < 200; w += step) {
            generated.push(Number(w.toFixed(3)));
        }
        const merged = Array.from(new Set([...rows, ...generated])).sort((a, b) => a - b);
        commitSection({ ...section, rows: merged });
    };

    const handleAddRow = () => {
        const last = rows.length > 0 ? rows[rows.length - 1] : 0;
        const step = rows.length >= 2 ? Number((rows[1] - rows[0]).toFixed(3)) : 0.5;
        const nextW = Number((last + (step > 0 ? step : 0.5)).toFixed(3));
        commitSection({ ...section, rows: [...rows, nextW] });
    };

    const handleRemoveRow = (wToRemove) => {
        const nextRows = rows.filter((w) => w !== wToRemove);
        const nextCells = { ...cells };
        const nextCostCells = { ...costCells };
        delete nextCells[String(wToRemove)];
        delete nextCostCells[String(wToRemove)];
        commitSection({ ...section, rows: nextRows, cells: nextCells, costCells: nextCostCells });
    };

    const handleAddZone = () => {
        const nextNum = columns.length + 1;
        let key = String(nextNum);
        while (columns.some((c) => c.key === key)) {
            key = `${key}_1`;
        }
        commitSection({
            ...section,
            columns: [...columns, { key, label: `Zone ${nextNum}`, sublabel: '', countries: [] }],
        });
    };

    const handleRenameZone = (idx, field, val) => {
        const nextCols = columns.map((c, i) => (i === idx ? { ...c, [field]: val } : c));
        commitSection({ ...section, columns: nextCols });
    };

    const handleRemoveZone = (idx) => {
        const target = columns[idx];
        if (!target || columns.length <= 1) return;
        const nextCols = columns.filter((_, i) => i !== idx);
        const nextCells = {};
        for (const [wKey, rowObj] of Object.entries(cells)) {
            const copy = { ...(rowObj || {}) };
            delete copy[target.key];
            nextCells[wKey] = copy;
        }
        const nextCostCells = {};
        for (const [wKey, rowObj] of Object.entries(costCells)) {
            const copy = { ...(rowObj || {}) };
            delete copy[target.key];
            nextCostCells[wKey] = copy;
        }
        const nextOverMax = { ...(section?.overMaxPerKg || {}) };
        delete nextOverMax[target.key];
        commitSection({ ...section, columns: nextCols, cells: nextCells, costCells: nextCostCells, overMaxPerKg: nextOverMax });
    };

    const handleUpdateZoneCountries = (idx, rawText) => {
        const list = Array.from(
            new Set(
                rawText
                    .split(/[\s,;]+/)
                    .map((s) => s.trim().toUpperCase())
                    .filter(Boolean)
            )
        );
        const nextCols = columns.map((c, i) => (i === idx ? { ...c, countries: list } : c));
        commitSection({ ...section, columns: nextCols });
    };

    // Detect duplicate countries across columns in this section
    const duplicateCountries = useMemo(() => {
        const seen = new Map();
        const dupes = new Set();
        for (const col of columns) {
            for (const c of col.countries || []) {
                if (seen.has(c)) dupes.add(c);
                seen.set(c, col.key);
            }
        }
        return Array.from(dupes);
    }, [columns]);

    return (
        <div className="space-y-3">
            {/* Grid Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2 py-1" dir="ltr">
                        <span className="text-[11px] font-bold text-slate-500">kg:</span>
                        <input
                            type="number"
                            step="0.5"
                            value={genRange.from}
                            onChange={(e) => setGenRange((g) => ({ ...g, from: e.target.value }))}
                            className="w-12 text-xs font-mono bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
                            title="From weight"
                        />
                        <span className="text-slate-400">→</span>
                        <input
                            type="number"
                            step="0.5"
                            value={genRange.to}
                            onChange={(e) => setGenRange((g) => ({ ...g, to: e.target.value }))}
                            className="w-12 text-xs font-mono bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
                            title="To weight"
                        />
                        <span className="text-[11px] text-slate-400">+</span>
                        <input
                            type="number"
                            step="0.5"
                            value={genRange.step}
                            onChange={(e) => setGenRange((g) => ({ ...g, step: e.target.value }))}
                            className="w-12 text-xs font-mono bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
                            title="Step"
                        />
                        <button
                            type="button"
                            onClick={handleGenerateWeights}
                            className="px-2 py-0.5 rounded-lg bg-primary/10 text-primary text-[11px] font-bold hover:bg-primary/20 cursor-pointer"
                        >
                            {lang === 'ar' ? 'توليد' : 'Generate'}
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={handleAddRow}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-sm">add</span>
                        <span>{lang === 'ar' ? 'صف وزن' : 'Row'}</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleAddZone}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-sm">view_column</span>
                        <span>{lang === 'ar' ? 'منطقة جديدة' : '+ Zone'}</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setShowCountriesPanel((v) => !v)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-bold cursor-pointer ${
                            showCountriesPanel
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'
                        }`}
                    >
                        <span className="material-symbols-outlined text-sm">public</span>
                        <span>{lang === 'ar' ? 'دول المناطق' : 'Zone Countries'}</span>
                    </button>
                </div>

                <div className="flex items-center gap-2">
                    {canViewCostData && (
                        <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[11px] font-bold">
                            {[
                                { id: 'selling', label: lang === 'ar' ? 'البيع' : 'Selling' },
                                { id: 'cost', label: lang === 'ar' ? 'التكلفة' : 'Tariff Cost' },
                                { id: 'split', label: lang === 'ar' ? 'الهامش' : 'Split Margin' },
                            ].map((mode) => (
                                <button
                                    key={mode.id}
                                    type="button"
                                    onClick={() => {
                                        setEditingCell(null);
                                        setViewMode(mode.id);
                                    }}
                                    className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                                        effectiveViewMode === mode.id
                                            ? mode.id === 'cost'
                                                ? 'bg-violet-600 text-white'
                                                : mode.id === 'split'
                                                    ? 'bg-emerald-600 text-white'
                                                    : 'bg-primary text-white'
                                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    }`}
                                >
                                    {mode.label}
                                </button>
                            ))}
                        </div>
                    )}

                    <button
                        type="button"
                        disabled={history.length === 0}
                        onClick={handleUndo}
                        className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                        title="Undo (Ctrl+Z)"
                    >
                        <span className="material-symbols-outlined text-base">undo</span>
                    </button>
                    <button
                        type="button"
                        disabled={redoStack.length === 0}
                        onClick={handleRedo}
                        className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                        title="Redo (Ctrl+Y)"
                    >
                        <span className="material-symbols-outlined text-base">redo</span>
                    </button>
                </div>
            </div>

            {duplicateCountries.length > 0 && (
                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 font-semibold">
                    {lang === 'ar'
                        ? `تنبيه: الدول التالية مكررة في أكثر من منطقة: ${duplicateCountries.join(', ')}`
                        : `Country conflict: ${duplicateCountries.join(', ')} assigned to multiple zones in this section.`}
                </div>
            )}

            <div className="flex flex-col lg:flex-row gap-4">
                {/* Main Grid */}
                <div
                    ref={gridRef}
                    tabIndex={0}
                    onKeyDown={handleGridKeyDown}
                    onCopy={handleCopy}
                    onPaste={handlePaste}
                    className="flex-1 overflow-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/40 select-none"
                >
                    <table className="w-full text-xs font-mono tabular-nums border-collapse" dir="ltr">
                        <thead className={`${theme.header} sticky top-0 z-10`}>
                            <tr>
                                <th className={`px-3 py-2.5 text-center font-bold border-b border-e ${theme.border} w-24`}>
                                    Weight (kg)
                                </th>
                                {columns.map((col, cIdx) => {
                                    const colTheme = COLUMN_THEMES[cIdx % COLUMN_THEMES.length];
                                    return (
                                    <th key={col.key} className={`px-2 py-2 border-b border-e ${theme.border} min-w-[110px] ${colTheme.head}`}>
                                        <div className="flex items-center justify-between gap-1">
                                            <input
                                                type="text"
                                                value={col.label}
                                                onChange={(e) => handleRenameZone(cIdx, 'label', e.target.value)}
                                                className="w-full bg-transparent text-center font-bold focus:outline-none focus:bg-white/20 rounded px-1 placeholder:opacity-70"
                                                placeholder="Zone"
                                            />
                                            {columns.length > 1 && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveZone(cIdx)}
                                                    className="opacity-70 hover:opacity-100 cursor-pointer"
                                                    title="Remove zone"
                                                >
                                                    <span className="material-symbols-outlined text-xs">close</span>
                                                </button>
                                            )}
                                        </div>
                                        <input
                                            type="text"
                                            value={col.sublabel || ''}
                                            onChange={(e) => handleRenameZone(cIdx, 'sublabel', e.target.value)}
                                            className="w-full bg-transparent text-center text-[10px] font-normal opacity-85 focus:outline-none placeholder:opacity-60"
                                            placeholder="Sublabel (e.g. Europe)"
                                        />
                                    </th>
                                    );
                                })}
                                <th className={`w-9 border-b ${theme.border}`} />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((w, rIdx) => {
                                const wKey = String(w);
                                const prevWKey = rIdx > 0 ? String(rows[rIdx - 1]) : null;
                                return (
                                    <tr key={wKey} className="odd:bg-white even:bg-slate-50/80 dark:odd:bg-slate-900 dark:even:bg-slate-800/35 hover:bg-primary/5 transition-colors">
                                        <td className={`px-3 py-1.5 text-center font-bold border-b border-e border-slate-200 dark:border-slate-800 ${theme.weight}`}>
                                            {Number(w).toFixed(1)}
                                        </td>
                                        {columns.map((col, cIdx) => {
                                            const primaryField = effectiveViewMode === 'cost' ? 'cost' : 'price';
                                            const primaryMap = primaryField === 'cost' ? costCells : cells;
                                            const baselineMap = primaryField === 'cost' ? baselineSection?.costCells : baselineSection?.cells;

                                            const rawVal = primaryMap[wKey]?.[col.key];
                                            const baseVal = baselineMap?.[wKey]?.[col.key];
                                            const isDirty = baseVal !== rawVal && !(baseVal === undefined && (rawVal === undefined || rawVal === ''));
                                            const isInvalid = !isValidNonNeg(rawVal);

                                            const prevVal = prevWKey ? primaryMap[prevWKey]?.[col.key] : undefined;
                                            const isDescending =
                                                isValidNonNeg(rawVal) &&
                                                rawVal !== undefined &&
                                                rawVal !== '' &&
                                                isValidNonNeg(prevVal) &&
                                                prevVal !== undefined &&
                                                prevVal !== '' &&
                                                Number(rawVal) < Number(prevVal);

                                            const isSelected =
                                                rIdx >= normBounds.minR &&
                                                rIdx <= normBounds.maxR &&
                                                cIdx >= normBounds.minC &&
                                                cIdx <= normBounds.maxC;
                                            const isEditingThis =
                                                editingCell && editingCell.r === rIdx && editingCell.c === cIdx && editingCell.field === primaryField;

                                            const sellingVal = cells[wKey]?.[col.key];
                                            const costVal = costCells[wKey]?.[col.key];
                                            const margin =
                                                effectiveViewMode === 'split' &&
                                                sellingVal !== undefined &&
                                                sellingVal !== '' &&
                                                costVal !== undefined &&
                                                costVal !== '' &&
                                                Number.isFinite(Number(sellingVal)) &&
                                                Number.isFinite(Number(costVal))
                                                    ? Number(sellingVal) - Number(costVal)
                                                    : null;

                                            const colTheme = COLUMN_THEMES[cIdx % COLUMN_THEMES.length];
                                            let cellBg = colTheme.cell;
                                            if (isInvalid) cellBg = 'bg-rose-100 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300';
                                            else if (isDescending) cellBg = 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200';
                                            else if (isDirty) cellBg = 'bg-sky-50 dark:bg-sky-950/30';

                                            return (
                                                <td
                                                    key={col.key}
                                                    onMouseDown={(e) => {
                                                        gridRef.current?.focus();
                                                        if (e.shiftKey) {
                                                            setSelection((prev) => ({ ...prev, r2: rIdx, c2: cIdx }));
                                                        } else {
                                                            setSelection({ r1: rIdx, c1: cIdx, r2: rIdx, c2: cIdx });
                                                            setIsDragging(true);
                                                        }
                                                    }}
                                                    onMouseEnter={() => {
                                                        if (isDragging) {
                                                            setSelection((prev) => ({ ...prev, r2: rIdx, c2: cIdx }));
                                                        }
                                                    }}
                                                    onDoubleClick={() =>
                                                        setEditingCell({
                                                            r: rIdx,
                                                            c: cIdx,
                                                            field: primaryField,
                                                            draft: rawVal !== undefined ? String(rawVal) : '',
                                                        })
                                                    }
                                                    title={isDescending ? 'Lower than weight row above' : undefined}
                                                    className={`px-2 py-1.5 text-center border-b border-e border-slate-200 dark:border-slate-800 cursor-cell ${cellBg} ${
                                                        isSelected ? 'ring-2 ring-inset ring-primary' : ''
                                                    }`}
                                                >
                                                    {isEditingThis ? (
                                                        <input
                                                            ref={inputRef}
                                                            type="text"
                                                            value={editingCell.draft}
                                                            onChange={(e) =>
                                                                setEditingCell((prev) => ({ ...prev, draft: e.target.value }))
                                                            }
                                                            onBlur={() => {
                                                                setCellValue(rIdx, cIdx, editingCell.draft, primaryField);
                                                                setEditingCell(null);
                                                            }}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter') {
                                                                    e.preventDefault();
                                                                    setCellValue(rIdx, cIdx, editingCell.draft, primaryField);
                                                                    setEditingCell(null);
                                                                    moveSelection(1, 0, false);
                                                                    gridRef.current?.focus();
                                                                } else if (e.key === 'Tab') {
                                                                    e.preventDefault();
                                                                    setCellValue(rIdx, cIdx, editingCell.draft, primaryField);
                                                                    setEditingCell(null);
                                                                    moveSelection(0, e.shiftKey ? -1 : 1, false);
                                                                    gridRef.current?.focus();
                                                                } else if (e.key === 'Escape') {
                                                                    e.preventDefault();
                                                                    setEditingCell(null);
                                                                    gridRef.current?.focus();
                                                                }
                                                            }}
                                                            className="w-full text-center bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none"
                                                        />
                                                    ) : (
                                                        <div className={`font-semibold min-h-[18px] ${
                                                            primaryField === 'cost'
                                                                ? 'text-violet-700 dark:text-violet-300'
                                                                : 'text-slate-900 dark:text-slate-100'
                                                        }`}>
                                                            {rawVal !== undefined && rawVal !== '' ? format3(rawVal) : '—'}
                                                        </div>
                                                    )}

                                                    {effectiveViewMode === 'split' && canViewCostData && (
                                                        <div className="mt-1 pt-1 border-t border-slate-200/70 dark:border-slate-700/70 flex items-center justify-between gap-1 text-[10px]">
                                                            <input
                                                                type="text"
                                                                placeholder="cost"
                                                                value={costVal !== undefined ? String(costVal) : ''}
                                                                onClick={(e) => e.stopPropagation()}
                                                                onChange={(e) => setCellValue(rIdx, cIdx, e.target.value, 'cost')}
                                                                className="w-14 text-center bg-slate-100 dark:bg-slate-800 rounded px-1 text-slate-600 dark:text-slate-300"
                                                            />
                                                            <span className={margin !== null && margin < 0 ? 'text-rose-600 font-bold' : 'text-emerald-600 font-bold'}>
                                                                {margin !== null ? `${margin >= 0 ? '+' : ''}${margin.toFixed(3)}` : ''}
                                                            </span>
                                                        </div>
                                                    )}
                                                </td>
                                            );
                                        })}
                                        <td className="px-1 py-1.5 text-center border-b border-slate-200 dark:border-slate-800">
                                            <button
                                                type="button"
                                                onClick={() => handleRemoveRow(w)}
                                                className="text-slate-400 hover:text-rose-500 cursor-pointer"
                                                title="Remove weight row"
                                            >
                                                <span className="material-symbols-outlined text-sm">delete</span>
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    <div className="px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 flex flex-wrap items-center justify-between gap-2">
                        <span>
                            {effectiveViewMode === 'cost'
                                ? (lang === 'ar'
                                    ? `وضع التكلفة (${currency}) • Ctrl+C / Ctrl+V ينسخ ويلصق خلايا التكلفة (costCells) مع Excel`
                                    : `Tariff Cost mode (${currency}) • Ctrl+C / Ctrl+V copies & pastes costCells with Excel & Sheets`)
                                : (lang === 'ar'
                                    ? `الأسعار بـ ${currency} • Ctrl+C / Ctrl+V للنسخ واللصق مع Excel • الأسهم للتنقل`
                                    : `Prices in ${currency} • Ctrl+C / Ctrl+V works with Excel & Sheets • Arrows/Tab to navigate`)}
                        </span>
                        <div className="flex items-center gap-3">
                            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-sky-200 inline-block" /> {lang === 'ar' ? 'معدّل' : 'Edited'}</span>
                            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-amber-200 inline-block" /> {lang === 'ar' ? 'أقل من الصف السابق' : 'Lower than row above'}</span>
                            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-xs bg-rose-200 inline-block" /> {lang === 'ar' ? 'قيمة غير صالحة' : 'Invalid'}</span>
                        </div>
                    </div>
                </div>

                {/* Zone Countries Side Panel */}
                {showCountriesPanel && (
                    <div className="w-full lg:w-72 shrink-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                        <div className="flex items-center justify-between">
                            <h4 className="text-xs font-black uppercase text-slate-700 dark:text-slate-200">
                                {lang === 'ar' ? 'تعيين الدول للمناطق' : 'Zone Country Mapping'}
                            </h4>
                            <button type="button" onClick={() => setShowCountriesPanel(false)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                                <span className="material-symbols-outlined text-base">close</span>
                            </button>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {lang === 'ar'
                                ? 'أدخل رموز الدول ISO-2 مفصولة بفاصلة (مثال: KW, SA, AE).'
                                : 'Enter ISO-2 country codes separated by commas (e.g. KW, SA, AE).'}
                        </p>
                        {onApplyZonesToAllSections && (
                            <button
                                type="button"
                                onClick={() => onApplyZonesToAllSections(columns)}
                                className="w-full py-1.5 px-3 rounded-xl bg-primary/10 text-primary text-[11px] font-bold hover:bg-primary/20 cursor-pointer"
                            >
                                {lang === 'ar' ? 'تطبيق نفس المناطق على كل الأقسام' : 'Apply same zones to all carriers'}
                            </button>
                        )}
                        <div className="space-y-3 max-h-[420px] overflow-y-auto pe-1">
                            {columns.map((col, idx) => (
                                <div key={col.key} className="space-y-1">
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                                        {col.label} {col.sublabel ? `(${col.sublabel})` : ''}
                                    </label>
                                    <textarea
                                        rows={2}
                                        dir="ltr"
                                        value={(col.countries || []).join(', ')}
                                        onChange={(e) => handleUpdateZoneCountries(idx, e.target.value)}
                                        placeholder="KW, SA, AE, BH, OM, QA"
                                        className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono text-slate-900 dark:text-slate-100"
                                    />
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
