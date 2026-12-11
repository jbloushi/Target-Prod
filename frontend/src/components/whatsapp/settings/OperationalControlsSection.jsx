import React from 'react';
import { REPETITION_MODES } from './constants';
import AccessibleSwitch from './AccessibleSwitch';

export const OperationalControlsSection = ({ config, onChange, t, isRTL }) => {
  const repetitionConfig = config.repetitionConfig || { mode: 'PER_TRANSITION', dedupeWindowMinutes: 0 };

  const updateField = (field, value) => {
    onChange({ ...config, [field]: value });
  };

  const updateRepetition = (patch) => {
    onChange({
      ...config,
      repetitionConfig: {
        ...repetitionConfig,
        ...patch
      }
    });
  };

  return (
    <div className="space-y-5" data-testid="section-operational-controls">
      {/* Kuwait Quiet Hours */}
      <div className="card bg-base-100 border border-base-200 shadow-sm">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-base-200">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-xl">nights_stay</span>
              <h3 className="text-sm font-black uppercase tracking-wider text-base-content">
                {t('wa_quiet_hours_title')}
              </h3>
            </div>
            <AccessibleSwitch
              checked={Boolean(config.quietHoursEnabled)}
              onChange={(val) => updateField('quietHoursEnabled', val)}
              ariaLabel={t('wa_quiet_hours_title')}
              testId="quiet-hours-enabled-switch"
              size="sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1">
              <label htmlFor="wa-qh-start" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_quiet_hours_start')}
              </label>
              <input
                id="wa-qh-start"
                type="time"
                data-testid="quiet-hours-start-input"
                value={config.quietHoursStart || '22:00'}
                onChange={(e) => updateField('quietHoursStart', e.target.value)}
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-qh-end" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_quiet_hours_end')}
              </label>
              <input
                id="wa-qh-end"
                type="time"
                data-testid="quiet-hours-end-input"
                value={config.quietHoursEnd || '08:00'}
                onChange={(e) => updateField('quietHoursEnd', e.target.value)}
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-qh-tz" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_quiet_hours_tz')}
              </label>
              <input
                id="wa-qh-tz"
                type="text"
                dir="ltr"
                data-testid="quiet-hours-tz-input"
                value={config.quietHoursTimezone || 'Asia/Kuwait'}
                onChange={(e) => updateField('quietHoursTimezone', e.target.value)}
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <span className="text-xs font-bold text-base-content/70 uppercase block">
                {isRTL ? 'استثناء التوصيل الفوري' : 'Bypass for Deliveries'}
              </span>
              <div className="flex items-center justify-between p-2 rounded-lg border border-base-200 bg-base-200/40">
                <span className="text-[11px] font-semibold">allowDeliveryQuietHours</span>
                <AccessibleSwitch
                  checked={Boolean(config.allowDeliveryQuietHours)}
                  onChange={(val) => updateField('allowDeliveryQuietHours', val)}
                  ariaLabel="Allow delivery quiet hours"
                  testId="allow-delivery-quiet-hours-toggle"
                  size="sm"
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Global Repetition & Retention & Alert Thresholds */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Global Repetition */}
        <div className="card bg-base-100 border border-base-200 shadow-sm">
          <div className="card-body p-4 space-y-3">
            <div className="flex items-center gap-2 pb-2 border-b border-base-200">
              <span className="material-symbols-outlined text-primary text-lg">repeat</span>
              <h4 className="text-xs font-black uppercase text-base-content">{t('wa_rule_repetition')}</h4>
            </div>
            <div className="space-y-2 text-xs">
              <div className="space-y-1">
                <label htmlFor="wa-global-rep-mode" className="text-[11px] font-bold text-base-content/70">
                  {isRTL ? 'الوضع الافتراضي للتكرار' : 'Global Default Mode'}
                </label>
                <select
                  id="wa-global-rep-mode"
                  data-testid="global-repetition-mode-select"
                  value={repetitionConfig.mode || 'PER_TRANSITION'}
                  onChange={(e) => updateRepetition({ mode: e.target.value })}
                  className="select select-bordered select-sm w-full text-xs"
                >
                  {REPETITION_MODES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {isRTL ? m.labelAr : m.labelEn}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="wa-global-dedupe-min" className="text-[11px] font-bold text-base-content/70">
                  {t('wa_rule_cooldown_minutes')}
                </label>
                <input
                  id="wa-global-dedupe-min"
                  type="number"
                  min={0}
                  value={repetitionConfig.dedupeWindowMinutes ?? 0}
                  onChange={(e) => updateRepetition({ dedupeWindowMinutes: Math.max(0, Number(e.target.value) || 0) })}
                  className="input input-bordered input-sm w-full font-mono text-xs"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Retention Settings (autoDeleteEnabled explicitly disabled/locked) */}
        <div className="card bg-base-100 border border-base-200 shadow-sm" data-testid="retention-settings-card">
          <div className="card-body p-4 space-y-3">
            <div className="flex items-center gap-2 pb-2 border-b border-base-200">
              <span className="material-symbols-outlined text-primary text-lg">inventory</span>
              <h4 className="text-xs font-black uppercase text-base-content">
                {isRTL ? 'سياسة الاحتفاظ بالسجلات' : 'Log Retention Policy'}
              </h4>
            </div>
            <div className="space-y-2.5 text-xs">
              <div className="space-y-1">
                <label htmlFor="wa-retention-days" className="text-[11px] font-bold text-base-content/70">
                  {t('wa_retention_days')}
                </label>
                <input
                  id="wa-retention-days"
                  type="number"
                  min={30}
                  max={3650}
                  data-testid="retention-days-input"
                  value={config.retentionDays ?? 365}
                  onChange={(e) => updateField('retentionDays', Math.max(30, Number(e.target.value) || 365))}
                  className="input input-bordered input-sm w-full font-mono text-xs"
                />
              </div>
              <div className="p-2.5 rounded-lg bg-base-200/50 border border-base-200 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[11px] text-base-content/80">{t('wa_auto_delete_enabled')}</span>
                  <AccessibleSwitch
                    checked={false}
                    disabled={true}
                    onChange={() => {}}
                    ariaLabel={t('wa_auto_delete_enabled')}
                    testId="auto-delete-locked-switch"
                    size="sm"
                  />
                </div>
                <p className="text-[10px] text-base-content/60">
                  {isRTL
                    ? 'معطل ومقفل حالياً بانتظار المراجعة القانونية والامتثال.'
                    : 'Explicitly disabled and locked pending compliance review.'}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Alert Thresholds */}
        <div className="card bg-base-100 border border-base-200 shadow-sm" data-testid="alert-thresholds-card">
          <div className="card-body p-4 space-y-3">
            <div className="flex items-center gap-2 pb-2 border-b border-base-200">
              <span className="material-symbols-outlined text-primary text-lg">notifications_active</span>
              <h4 className="text-xs font-black uppercase text-base-content">{t('wa_alert_thresholds')}</h4>
            </div>
            <div className="space-y-2.5 text-xs">
              <div className="space-y-1">
                <label htmlFor="wa-overdue-queue-min" className="text-[11px] font-bold text-base-content/70">
                  {t('wa_overdue_queue_threshold')}
                </label>
                <input
                  id="wa-overdue-queue-min"
                  type="number"
                  min={1}
                  data-testid="overdue-queue-threshold-input"
                  value={config.overdueQueueThresholdMinutes ?? 15}
                  onChange={(e) => updateField('overdueQueueThresholdMinutes', Math.max(1, Number(e.target.value) || 15))}
                  className="input input-bordered input-sm w-full font-mono text-xs"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="wa-missing-receipt-min" className="text-[11px] font-bold text-base-content/70">
                  {t('wa_missing_receipt_threshold')}
                </label>
                <input
                  id="wa-missing-receipt-min"
                  type="number"
                  min={1}
                  data-testid="missing-receipt-threshold-input"
                  value={config.missingReceiptThresholdMinutes ?? 60}
                  onChange={(e) => updateField('missingReceiptThresholdMinutes', Math.max(1, Number(e.target.value) || 60))}
                  className="input input-bordered input-sm w-full font-mono text-xs"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default OperationalControlsSection;
