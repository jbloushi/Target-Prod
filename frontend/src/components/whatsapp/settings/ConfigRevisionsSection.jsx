import React from 'react';

export const ConfigRevisionsSection = ({ revisions = [], loading, onRefresh, t, isRTL }) => {
  return (
    <div className="space-y-4" data-testid="section-config-revisions">
      <div className="card bg-base-100 border border-base-200 shadow-sm">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-base-200">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-xl">history</span>
              <h3 className="text-sm font-black uppercase tracking-wider text-base-content">
                {t('wa_revisions_title')}
              </h3>
            </div>
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="btn btn-outline btn-xs gap-1"
            >
              {loading ? <span className="loading loading-spinner loading-xs" /> : <span className="material-symbols-outlined text-sm">refresh</span>}
              <span>{isRTL ? 'تحديث' : 'Refresh'}</span>
            </button>
          </div>

          {revisions.length === 0 ? (
            <div
              data-testid="empty-revisions-state"
              className="p-8 text-center text-xs text-base-content/60 bg-base-200/30 rounded-xl border border-dashed border-base-300"
            >
              {t('wa_empty_revisions')}
            </div>
          ) : (
            <div className="space-y-3">
              {revisions.map((rev) => (
                <div
                  key={rev.id || rev.version}
                  data-testid={`revision-item-v${rev.version}`}
                  className="p-3.5 rounded-xl border border-base-200 bg-base-100 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="badge badge-primary badge-sm font-mono font-bold">v{rev.version}</span>
                      <span className="text-xs font-bold text-base-content">
                        {rev.changedByName || rev.changedById || (isRTL ? 'مدير النظام' : 'System Admin')}
                      </span>
                    </div>
                    <span className="text-[11px] text-base-content/50 font-mono">
                      {rev.createdAt ? new Date(rev.createdAt).toLocaleString(isRTL ? 'ar-KW' : 'en-US') : ''}
                    </span>
                  </div>

                  {rev.changeSummary && (
                    <p className="text-xs text-base-content/80">
                      <strong>{t('wa_revision_summary')}:</strong> {rev.changeSummary}
                    </p>
                  )}

                  {rev.diffJson && Object.keys(rev.diffJson).length > 0 && (
                    <details className="text-xs">
                      <summary className="cursor-pointer font-semibold text-primary text-[11px]">
                        {t('wa_revision_diff')}
                      </summary>
                      <pre className="mt-2 p-2.5 rounded-lg bg-base-200/50 text-[11px] font-mono overflow-x-auto">
                        {JSON.stringify(rev.diffJson, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ConfigRevisionsSection;
