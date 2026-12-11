import React, { useState } from 'react';
import {
  EVENT_METRIC_CONFIG,
  REPETITION_MODES,
  SENDER_ROUTE_OPTIONS,
  getEventLabel,
  getRecipientRoleLabel,
  normalizeRecipientRole,
  validateRuleVariables
} from './constants';
import AccessibleSwitch from './AccessibleSwitch';
import TemplatePickerModal from './TemplatePickerModal';

export const ShipmentRulesSection = ({
  rules = [],
  legacyConflicts = [],
  templates = [],
  onRuleChange,
  onResolveLegacyConflicts,
  t,
  isRTL
}) => {
  const [editingRuleIndex, setEditingRuleIndex] = useState(null);
  const [ruleValidationError, setRuleValidationError] = useState(null);

  const lifecycleRules = rules
    .map((rule, index) => ({ rule, originalIndex: index }))
    .filter(({ rule }) => !rule.category || rule.category === 'SHIPMENT_LIFECYCLE');

  const getTemplateByName = (name) => templates.find((tpl) => tpl.name === name) || null;

  const handleToggleEnabled = (originalIndex, rule, nextValue) => {
    setRuleValidationError(null);
    if (nextValue) {
      const tpl = getTemplateByName(rule.templateName);
      if (!rule.templateName) {
        setRuleValidationError(
          isRTL
            ? `يرجى اختيار قالب معتمد للقاعدة "${getEventLabel(rule.eventType, true)}" قبل التفعيل.`
            : `Select an approved template for "${getEventLabel(rule.eventType, false)}" before enabling.`
        );
        return;
      }
      if (tpl) {
        const check = validateRuleVariables(rule, tpl);
        if (!check.valid) {
          setRuleValidationError(
            isRTL
              ? `يرجى تعيين المتغيرات المطلوبة (${check.missing.join(', ')}) قبل التفعيل.`
              : `Map required variables (${check.missing.join(', ')}) before enabling.`
          );
          return;
        }
      }
    }
    onRuleChange(originalIndex, { enabled: nextValue });
  };

  const editingRule = editingRuleIndex !== null ? rules[editingRuleIndex] : null;

  return (
    <div className="space-y-4" data-testid="section-shipment-rules">
      {/* Legacy Conflict Resolution Banner */}
      {Array.isArray(legacyConflicts) && legacyConflicts.length > 0 && (
        <div
          data-testid="legacy-conflicts-banner"
          className="alert alert-warning rounded-2xl border border-warning/40 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-bold text-sm">
              <span className="material-symbols-outlined text-lg">merge_type</span>
              <span>
                {isRTL
                  ? `تم اكتشاف ${legacyConflicts.length} تعارضاً مع الأدوار القديمة (shipper/consignee)`
                  : `${legacyConflicts.length} legacy role conflict(s) detected`}
              </span>
            </div>
            <ul className="text-xs space-y-0.5 ps-6 list-disc">
              {legacyConflicts.map((c, idx) => (
                <li key={idx}>
                  <span className="font-mono">{c.canonicalKey}</span>:{' '}
                  {isRTL
                    ? `تم الحفاظ على الحالة المعطلة (${String(c.resolvedEnabled)})`
                    : `resolved to ${c.resolvedEnabled ? 'enabled' : 'disabled'} (disabled state preserved)`}
                </li>
              ))}
            </ul>
          </div>
          {onResolveLegacyConflicts && (
            <button
              type="button"
              data-testid="resolve-legacy-conflicts-btn"
              onClick={onResolveLegacyConflicts}
              className="btn btn-warning btn-xs sm:btn-sm font-bold shrink-0"
            >
              {isRTL ? 'توحيد وحفظ القواعد' : 'Normalize & Save'}
            </button>
          )}
        </div>
      )}

      {ruleValidationError && (
        <div className="alert alert-error py-2 text-xs rounded-xl" data-testid="rule-validation-error">
          <span className="material-symbols-outlined text-base">error</span>
          <span>{ruleValidationError}</span>
        </div>
      )}

      <div className="card bg-base-100 border border-base-200 shadow-sm overflow-hidden">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-base-200">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-xl">rule</span>
              <h3 className="text-sm font-black uppercase tracking-wider text-base-content">
                {t('wa_rules_title')}
              </h3>
            </div>
            <span className="badge badge-ghost badge-sm font-mono">{lifecycleRules.length}</span>
          </div>

          {lifecycleRules.length === 0 ? (
            <div
              data-testid="empty-rules-state"
              className="p-8 text-center text-xs text-base-content/60 bg-base-200/30 rounded-xl border border-dashed border-base-300"
            >
              {t('wa_empty_rules')}
            </div>
          ) : (
            <>
              {/* Mobile Cards (md:hidden) - Zero horizontal scrolling */}
              <div className="md:hidden space-y-3" data-testid="shipment-rules-mobile">
                {lifecycleRules.map(({ rule, originalIndex }) => {
                  const meta = EVENT_METRIC_CONFIG[rule.eventType] || { icon: 'notifications' };
                  const tpl = getTemplateByName(rule.templateName);
                  const varCheck = tpl ? validateRuleVariables(rule, tpl) : { valid: Boolean(rule.templateName), missing: [] };
                  const repetitionMode = rule.repetitionConfig?.mode || 'PER_TRANSITION';
                  const normalizedRole = normalizeRecipientRole(rule.recipientRole);

                  return (
                    <div
                      key={`${rule.eventType}-${normalizedRole}-${originalIndex}`}
                      data-testid={`rule-card-${rule.eventType}-${normalizedRole}`}
                      className="p-3.5 rounded-xl border border-base-200 bg-base-100 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-bold text-xs text-base-content">
                            <span className="material-symbols-outlined text-base text-primary">{meta.icon}</span>
                            <span className="truncate">{getEventLabel(rule.eventType, isRTL)}</span>
                          </div>
                          <div className="text-[11px] text-base-content/60 mt-0.5">
                            {t('wa_rule_recipient_role')}: <span className="font-semibold">{getRecipientRoleLabel(normalizedRole, isRTL)}</span>
                          </div>
                        </div>
                        <AccessibleSwitch
                          checked={Boolean(rule.enabled)}
                          onChange={(val) => handleToggleEnabled(originalIndex, rule, val)}
                          ariaLabel={`${getEventLabel(rule.eventType, isRTL)} - ${getRecipientRoleLabel(normalizedRole, isRTL)}`}
                          testId={`rule-switch-mobile-${rule.eventType}-${normalizedRole}`}
                          size="sm"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 text-xs">
                        <div>
                          <div className="text-[11px] font-bold text-base-content/60 mb-1">{t('wa_rule_template')}</div>
                          <button
                            type="button"
                            data-testid={`pick-template-mobile-${rule.eventType}-${normalizedRole}`}
                            onClick={() => setEditingRuleIndex(originalIndex)}
                            className="btn btn-outline btn-xs w-full justify-between font-mono text-[11px]"
                          >
                            <span className="truncate">{rule.templateName || (isRTL ? 'اختر قالباً...' : 'Select template...')}</span>
                            <span className="badge badge-ghost badge-xs">{rule.language || 'en_US'}</span>
                          </button>
                          {!varCheck.valid && (
                            <div className="text-[10px] text-warning mt-1">
                              {isRTL ? 'متغيرات مفقودة' : 'Missing variables'}: {varCheck.missing.join(', ')}
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="text-[11px] font-bold text-base-content/60 block mb-1">
                              {t('wa_rule_sender_route')}
                            </label>
                            <select
                              value={rule.senderRoute || ''}
                              onChange={(e) => onRuleChange(originalIndex, { senderRoute: e.target.value || null })}
                              className="select select-bordered select-xs w-full text-[11px]"
                            >
                              {SENDER_ROUTE_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {isRTL ? opt.labelAr : opt.labelEn}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="text-[11px] font-bold text-base-content/60 block mb-1">
                              {t('wa_rule_repetition')}
                            </label>
                            <select
                              value={repetitionMode}
                              onChange={(e) =>
                                onRuleChange(originalIndex, {
                                  repetitionConfig: { ...(rule.repetitionConfig || {}), mode: e.target.value }
                                })
                              }
                              className="select select-bordered select-xs w-full text-[11px]"
                            >
                              {REPETITION_MODES.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {isRTL ? m.labelAr : m.labelEn}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-1 border-t border-base-200">
                          <span className="text-[11px] font-semibold text-base-content/70">
                            {isRTL ? 'تجاوز ساعات الهدوء' : 'Bypass Quiet Hours'}
                          </span>
                          <AccessibleSwitch
                            checked={Boolean(rule.allowQuietHoursBypass)}
                            onChange={(val) => onRuleChange(originalIndex, { allowQuietHoursBypass: val })}
                            ariaLabel={`${isRTL ? 'تجاوز ساعات الهدوء' : 'Bypass quiet hours'} ${rule.eventType}`}
                            testId={`rule-quiet-bypass-mobile-${rule.eventType}-${normalizedRole}`}
                            size="sm"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table (hidden md:block) */}
              <div className="hidden md:block overflow-x-auto" data-testid="shipment-rules-desktop">
                <table className="table table-sm w-full">
                  <thead>
                    <tr className="text-[11px] uppercase text-base-content/60">
                      <th>{isRTL ? 'الحدث والمستلم' : 'Event & Recipient'}</th>
                      <th>{t('wa_rule_enabled')}</th>
                      <th>{t('wa_rule_template')}</th>
                      <th>{t('wa_rule_language')}</th>
                      <th>{t('wa_rule_sender_route')}</th>
                      <th>{t('wa_rule_repetition')}</th>
                      <th>{isRTL ? 'تجاوز الهدوء' : 'Quiet Bypass'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lifecycleRules.map(({ rule, originalIndex }) => {
                      const meta = EVENT_METRIC_CONFIG[rule.eventType] || { icon: 'notifications' };
                      const tpl = getTemplateByName(rule.templateName);
                      const varCheck = tpl ? validateRuleVariables(rule, tpl) : { valid: Boolean(rule.templateName), missing: [] };
                      const repetitionMode = rule.repetitionConfig?.mode || 'PER_TRANSITION';
                      const normalizedRole = normalizeRecipientRole(rule.recipientRole);
                      const supportedLangs = Array.isArray(tpl?.languages) && tpl.languages.length > 0 ? tpl.languages : ['en_US', 'ar'];

                      return (
                        <tr key={`${rule.eventType}-${normalizedRole}-${originalIndex}`} className="hover">
                          <td>
                            <div className="flex items-center gap-2">
                              <span className="material-symbols-outlined text-base text-primary">{meta.icon}</span>
                              <div>
                                <div className="font-bold text-xs text-base-content">
                                  {getEventLabel(rule.eventType, isRTL)}
                                </div>
                                <div className="text-[11px] text-base-content/60">
                                  {getRecipientRoleLabel(normalizedRole, isRTL)}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td>
                            <AccessibleSwitch
                              checked={Boolean(rule.enabled)}
                              onChange={(val) => handleToggleEnabled(originalIndex, rule, val)}
                              ariaLabel={`${getEventLabel(rule.eventType, isRTL)} - ${getRecipientRoleLabel(normalizedRole, isRTL)}`}
                              testId={`rule-switch-desktop-${rule.eventType}-${normalizedRole}`}
                              size="sm"
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              data-testid={`pick-template-desktop-${rule.eventType}-${normalizedRole}`}
                              onClick={() => setEditingRuleIndex(originalIndex)}
                              className="btn btn-outline btn-xs font-mono text-[11px] gap-1.5"
                            >
                              <span className="material-symbols-outlined text-xs">article</span>
                              <span>{rule.templateName || (isRTL ? 'اختر قالباً' : 'Pick Template')}</span>
                            </button>
                            {!varCheck.valid && (
                              <div className="text-[10px] text-warning mt-0.5">
                                {isRTL ? 'ناقص' : 'Missing'}: {varCheck.missing.join(', ')}
                              </div>
                            )}
                          </td>
                          <td>
                            <select
                              aria-label={`${t('wa_rule_language')} ${rule.eventType}`}
                              value={rule.language || 'en_US'}
                              onChange={(e) => onRuleChange(originalIndex, { language: e.target.value })}
                              className="select select-bordered select-xs font-mono text-[11px]"
                            >
                              {supportedLangs.map((l) => (
                                <option key={l} value={l}>
                                  {l}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              aria-label={`${t('wa_rule_sender_route')} ${rule.eventType}`}
                              value={rule.senderRoute || ''}
                              onChange={(e) => onRuleChange(originalIndex, { senderRoute: e.target.value || null })}
                              className="select select-bordered select-xs text-[11px]"
                            >
                              {SENDER_ROUTE_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {isRTL ? opt.labelAr : opt.labelEn}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              aria-label={`${t('wa_rule_repetition')} ${rule.eventType}`}
                              value={repetitionMode}
                              onChange={(e) =>
                                onRuleChange(originalIndex, {
                                  repetitionConfig: { ...(rule.repetitionConfig || {}), mode: e.target.value }
                                })
                              }
                              className="select select-bordered select-xs text-[11px]"
                            >
                              {REPETITION_MODES.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {isRTL ? m.labelAr : m.labelEn}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <AccessibleSwitch
                              checked={Boolean(rule.allowQuietHoursBypass)}
                              onChange={(val) => onRuleChange(originalIndex, { allowQuietHoursBypass: val })}
                              ariaLabel={`${isRTL ? 'تجاوز ساعات الهدوء' : 'Bypass quiet hours'} ${rule.eventType}`}
                              testId={`rule-quiet-bypass-desktop-${rule.eventType}-${normalizedRole}`}
                              size="sm"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      <TemplatePickerModal
        isOpen={editingRuleIndex !== null}
        rule={editingRule}
        templates={templates}
        onClose={() => setEditingRuleIndex(null)}
        onApply={(updates) => {
          if (editingRuleIndex !== null) {
            onRuleChange(editingRuleIndex, updates);
          }
          setEditingRuleIndex(null);
        }}
        t={t}
        isRTL={isRTL}
      />
    </div>
  );
};

export default ShipmentRulesSection;
