import React from 'react';

const COLUMN_WIDTHS = ['w-28', 'w-36', 'w-40', 'w-24', 'w-20', 'w-24', 'w-16'];

const TableSkeleton = ({
  rows = 6,
  columns = 6,
  showCheckbox = false,
  className = '',
}) => {
  const rowList = Array.from({ length: Math.max(1, rows) });
  const colList = Array.from({ length: Math.max(1, columns) });

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label="Loading table rows"
      className={`w-full overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80 ${className}`}
    >
      {/* Header skeleton bar */}
      <div className="bg-slate-50/90 dark:bg-slate-800/70 px-4 py-3 flex items-center gap-4 border-b border-slate-200/80 dark:border-slate-800">
        {showCheckbox && (
          <div className="w-4 h-4 rounded bg-slate-200/90 dark:bg-slate-700 animate-pulse shrink-0" />
        )}
        {colList.map((_, colIdx) => (
          <div
            key={`head-${colIdx}`}
            className={`h-2.5 rounded-full bg-slate-200/90 dark:bg-slate-700 animate-pulse ${
              colIdx > 2 ? 'hidden sm:block' : ''
            } ${colIdx > 4 ? 'hidden lg:block' : ''} ${
              COLUMN_WIDTHS[colIdx % COLUMN_WIDTHS.length]
            }`}
          />
        ))}
      </div>

      {/* Shimmer rows */}
      {rowList.map((_, rowIdx) => (
        <div
          key={`row-${rowIdx}`}
          className="px-4 py-3.5 flex items-center justify-between gap-4 animate-pulse"
        >
          <div className="flex items-center gap-4 flex-1 min-w-0">
            {showCheckbox && (
              <div className="w-4 h-4 rounded bg-slate-200/80 dark:bg-slate-800 shrink-0" />
            )}
            {colList.map((__, colIdx) => (
              <div
                key={`cell-${rowIdx}-${colIdx}`}
                className={`space-y-1.5 min-w-0 ${
                  colIdx === 0 ? 'flex-1 sm:flex-initial' : ''
                } ${colIdx > 1 ? 'hidden sm:block' : ''} ${
                  colIdx > 3 ? 'hidden lg:block' : ''
                }`}
              >
                <div
                  className={`h-3 rounded-md bg-slate-200/85 dark:bg-slate-800 ${
                    COLUMN_WIDTHS[(colIdx + rowIdx) % COLUMN_WIDTHS.length]
                  }`}
                />
                {colIdx < 2 && (
                  <div className="h-2 w-20 rounded bg-slate-100 dark:bg-slate-800/60" />
                )}
              </div>
            ))}
          </div>
          <div className="w-14 h-6 rounded-lg bg-slate-200/80 dark:bg-slate-800 shrink-0" />
        </div>
      ))}
    </div>
  );
};

export default TableSkeleton;
