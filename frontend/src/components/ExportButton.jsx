import React, { useState, useEffect, useRef } from 'react';
import { format } from 'date-fns';
import { useSnackbar } from 'notistack';

const ExportButton = ({
    data,
    filename = 'export',
    sheetName = 'Sheet1',
    variant = 'secondary',
    className = '',
    size = 'sm'
}) => {
    const snackbar = useSnackbar();
    const enqueueSnackbar = snackbar?.enqueueSnackbar;
    const [feedbackState, setFeedbackState] = useState(null); // 'empty' | 'done' | null
    const timerRef = useRef(null);

    useEffect(() => {
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current);
        };
    }, []);

    const showFeedback = (next) => {
        setFeedbackState(next);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setFeedbackState(null), 2200);
    };

    const flattenValue = (value) => {
        if (value === null || value === undefined) return '';
        if (value instanceof Date) return value.toISOString();
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value);
    };

    const escapeCsvValue = (value) => {
        const text = flattenValue(value);
        if (/[",\r\n]/.test(text)) {
            return `"${text.replace(/"/g, '""')}"`;
        }
        return text;
    };

    const hasData = Array.isArray(data) && data.length > 0;

    const handleExport = () => {
        if (!hasData) {
            console.warn('No data to export');
            showFeedback('empty');
            enqueueSnackbar?.('No data available to export', { variant: 'warning' });
            return;
        }

        const headers = Array.from(
            data.reduce((keys, row) => {
                Object.keys(row || {}).forEach((key) => keys.add(key));
                return keys;
            }, new Set())
        );

        const rows = data.map((row) => headers.map((header) => escapeCsvValue(row?.[header])).join(','));
        const csv = [headers.map(escapeCsvValue).join(','), ...rows].join('\r\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);

        const link = document.createElement('a');
        link.href = url;
        link.download = `${filename}_${format(new Date(), 'yyyy-MM-dd_HHmm')}.csv`;
        link.setAttribute('aria-label', `Download ${sheetName} export`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        URL.revokeObjectURL(url);
        showFeedback('done');
        enqueueSnackbar?.(`Exported ${data.length} row(s) to CSV`, { variant: 'success' });
    };

    const variantClass = variant === 'primary' 
        ? 'btn-primary' 
        : variant === 'outline' 
            ? 'btn-outline' 
            : 'btn-outline btn-neutral';

    const sizeClass = size === 'xs' ? 'btn-xs' : size === 'sm' ? 'btn-sm' : '';

    return (
        <button
            type="button"
            aria-disabled={!hasData}
            title={!hasData ? 'No data available to export' : `Export ${data.length} row(s) to CSV`}
            className={`btn ${sizeClass} ${variantClass} gap-1.5 font-bold shadow-xs ${
                !hasData ? 'opacity-50 cursor-not-allowed' : ''
            } ${className}`}
            onClick={handleExport}
        >
            <span className="material-symbols-outlined text-sm" aria-hidden="true">
                {feedbackState === 'done' ? 'check_circle' : feedbackState === 'empty' ? 'info' : 'download'}
            </span>
            <span>
                {feedbackState === 'done'
                    ? 'Exported CSV'
                    : feedbackState === 'empty'
                        ? 'No Data to Export'
                        : 'Export CSV'}
            </span>
        </button>
    );
};

export default ExportButton;
