import React, { useState } from 'react';
import { whatsappService } from '../../../services/api';
import { EVENT_METRIC_CONFIG, getEventLabel, getRecipientRoleLabel } from './constants';

const CATEGORIES = [
  'SHIPMENT_LIFECYCLE',
  'STAFF_ACTION',
  'AUTH_OTP',
  'BILLING',
  'SUPPORT'
];

export const EffectivePolicyPreviewSection = ({ t, isRTL }) => {
  const [trackingNumber, setTrackingNumber] = useState('');
  const [eventType, setEventType] = useState('shipment_created');
  const [recipientRole, setRecipientRole] = useState('sender');
  const [category, setCategory] = useState('SHIPMENT_LIFECYCLE');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [preview, setPreview] = useState(null);

  const handlePreview = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const trimmed = trackingNumber.trim();
      const res = await whatsappService.previewPolicy({
        trackingNumber: trimmed || null,
        shipmentId: trimmed || null,
        eventType,
        recipientRole,
        category
      });
      setPreview(res?.preview || res);
    } catch (err) {
      setPreview(null);
      setError(err?.response?.data?.error || err?.message || 'Failed to preview policy');
    } finally {
      setLoading(false);
    }
  };

  const decisionBadgeClass =
    preview?.decision === 'SEND'
      ? 'badge-success'
      : preview?.decision === 'WAIT_QUIET_HOURS'
        ? 'badge-warning'
        : 'badge-error';

  return (
    <div className="space-y-4" data-testid="section-policy-preview">
      <div className="card bg-base-100 border border-base-200 shadow-sm">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-base-200">
            <span className="material-symbols-outlined text-primary text-xl">policy</span>
            <h3 className="text-sm font-black uppercase tracking-wider text-base-content">
              {t('wa_preview_policy_title')}
            </h3>
          </div>

          <form onSubmit={handlePreview} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div className="space-y-1">
              <label htmlFor="preview-tracking-input" className="text-xs font-bold text-base-content/70">
                {t('wa_preview_tracking_number')}
              </label>
              <input
                id="preview-tracking-input"
                type="text"
                dir="ltr"
                data-testid="preview-tracking-input"
                value={trackingNumber}
                onChange={(e) => setTrackingNumber(e.target.value)}
                placeholder="TRK-1001"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="preview-event-select" className="text-xs font-bold text-base-content/70">
                {t('wa_preview_event_type')}
              </label>
              <select
                id="preview-event-select"
                data-testid="preview-event-select"
                value={eventType}
                onChange={(e) => setEventType(e.target.value)}
                className="select select-bordered select-sm w-full text-xs"
              >
                {Object.keys(EVENT_METRIC_CONFIG).map((ev) => (
                  <option key={ev} value={ev}>
                    {getEventLabel(ev, isRTL)}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="preview-role-select" className="text-xs font-bold text-base-content/70">
                {t('wa_rule_recipient_role')}
              </label>
              <select
                id="preview-role-select"
                data-testid="preview-role-select"
                value={recipientRole}
                onChange={(e) => setRecipientRole(e.target.value)}
                className="select select-bordered select-sm w-full text-xs"
              >
                <option value="sender">{getRecipientRoleLabel('sender', isRTL)}</option>
                <option value="receiver">{getRecipientRoleLabel('receiver', isRTL)}</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="preview-category-select" className="text-xs font-bold text-base-content/70">
                {isRTL ? 'الفئة' : 'Category'}
              </label>
              <select
                id="preview-category-select"
                data-testid="preview-category-select"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="select select-bordered select-sm w-full text-xs font-mono"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              data-testid="run-policy-preview-btn"
              disabled={loading}
              className="btn btn-primary btn-sm font-bold text-xs gap-1.5"
            >
              {loading ? <span className="loading loading-spinner loading-xs" /> : <span className="material-symbols-outlined text-base">play_arrow</span>}
              <span>{t('wa_preview_run_btn')}</span>
            </button>
          </form>

          {error && (
            <div className="alert alert-error py-2 text-xs rounded-xl" data-testid="policy-preview-error">
              <span>{error}</span>
            </div>
          )}

          {preview && (
            <div
              data-testid="policy-preview-result"
              className="p-4 rounded-xl border border-base-200 bg-base-200/30 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-base-200">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-base-content/70">{t('wa_preview_decision')}:</span>
                  <span className={`badge badge-sm font-black ${decisionBadgeClass}`} data-testid="preview-decision-badge">
                    {preview.decision}
                  </span>
                </div>
                {preview.reasonCode && (
                  <span className="badge badge-ghost badge-xs font-mono">{preview.reasonCode}</span>
                )}
              </div>

              {preview.reason && (
                <p className="text-xs text-base-content/80" data-testid="preview-reason-text">
                  <strong>{t('wa_preview_reason')}:</strong> {preview.reason}
                </p>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-base-100 border border-base-200 space-y-1">
                  <div className="font-bold text-base-content/60 uppercase text-[10px]">
                    {t('wa_presend_recipient')}
                  </div>
                  <div className="font-bold">{preview.deliveryRecipient?.name || '—'}</div>
                  <div className="font-mono text-[11px]" dir="ltr">
                    {preview.deliveryRecipient?.phoneMasked || '—'}
                  </div>
                  <div className="text-[11px] text-base-content/60">
                    {getRecipientRoleLabel(preview.deliveryRecipient?.normalizedRole || recipientRole, isRTL)}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-base-100 border border-base-200 space-y-1">
                  <div className="font-bold text-base-content/60 uppercase text-[10px]">
                    {t('wa_preview_effective_sender')}
                  </div>
                  <div className="font-bold font-mono">{preview.sender?.provider || '—'}</div>
                  <div className="font-mono text-[11px]" dir="ltr">
                    {preview.sender?.senderPhoneMasked || preview.sender?.senderId || '—'}
                  </div>
                  {preview.sender?.inboxId && (
                    <div className="text-[11px] text-base-content/60 font-mono">
                      Inbox #{preview.sender.inboxId}
                    </div>
                  )}
                </div>

                <div className="p-3 rounded-lg bg-base-100 border border-base-200 space-y-1">
                  <div className="font-bold text-base-content/60 uppercase text-[10px]">
                    {t('wa_rule_template')}
                  </div>
                  <div className="font-bold font-mono">{preview.template?.name || '—'}</div>
                  <div className="text-[11px] text-base-content/60 font-mono">
                    {preview.template?.language || '—'} · {preview.template?.status || '—'}
                  </div>
                </div>
              </div>

              {preview.renderedPreview && (
                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-base-content/60 uppercase">
                    {t('wa_presend_template_preview')}
                  </div>
                  <pre className="p-3 rounded-lg bg-base-100 border border-base-200 text-xs whitespace-pre-wrap font-sans">
                    {preview.renderedPreview}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default EffectivePolicyPreviewSection;
