import React, { useState } from 'react';
import { getRecipientRoleLabel } from './constants';
import AccessibleSwitch from './AccessibleSwitch';
import TemplatePickerModal from './TemplatePickerModal';

const STAFF_ACTION_ITEMS = [
  { key: 'payment_link', labelEn: 'Payment Links', labelAr: 'روابط الدفع', icon: 'payments' },
  { key: 'location_request', labelEn: 'Location Requests', labelAr: 'طلبات الموقع', icon: 'location_on' },
  { key: 'return_link', labelEn: 'Return Portal Links', labelAr: 'روابط بوابة الإرجاع', icon: 'assignment_return' },
  { key: 'confirmed_resend', labelEn: 'Confirmed Resends', labelAr: 'إعادة الإرسال المؤكدة', icon: 'forward_to_inbox' }
];

export const StaffAndMessageFamiliesSection = ({
  config,
  templates = [],
  onChange,
  t,
  isRTL
}) => {
  const [pickingFor, setPickingFor] = useState(null);

  const staffPolicy = config.staffActionsPolicy || {};
  const authOtp = config.authOtpPolicy || {};
  const billing = config.billingPolicy || {};
  const support = config.supportPolicy || {};

  const updateStaffAction = (actionKey, patch) => {
    onChange({
      ...config,
      staffActionsPolicy: {
        ...staffPolicy,
        [actionKey]: {
          ...(staffPolicy[actionKey] || {}),
          ...patch
        }
      }
    });
  };

  const updateNested = (policyKey, patch) => {
    onChange({
      ...config,
      [policyKey]: {
        ...(config[policyKey] || {}),
        ...patch
      }
    });
  };

  return (
    <div className="space-y-5" data-testid="section-staff-and-families">
      {/* Staff Actions Policy */}
      <div className="card bg-base-100 border border-base-200 shadow-sm">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-base-200">
            <span className="material-symbols-outlined text-primary text-xl">admin_panel_settings</span>
            <h3 className="text-sm font-black uppercase tracking-wider text-base-content">
              {t('wa_policy_staff_actions')}
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {STAFF_ACTION_ITEMS.map((item) => {
              const entry = staffPolicy[item.key] || {};
              return (
                <div
                  key={item.key}
                  data-testid={`staff-action-card-${item.key}`}
                  className="p-4 rounded-xl border border-base-200 bg-base-100 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-primary text-lg">{item.icon}</span>
                      <span className="font-bold text-xs text-base-content">
                        {isRTL ? item.labelAr : item.labelEn}
                      </span>
                    </div>
                    <AccessibleSwitch
                      checked={Boolean(entry.enabled)}
                      onChange={(val) => updateStaffAction(item.key, { enabled: val })}
                      ariaLabel={`${isRTL ? item.labelAr : item.labelEn} ${t('wa_policy_enabled')}`}
                      testId={`staff-action-switch-${item.key}`}
                      size="sm"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {entry.recipientRole !== undefined && (
                      <div>
                        <label className="text-[11px] font-bold text-base-content/60 block mb-1">
                          {t('wa_rule_recipient_role')}
                        </label>
                        <select
                          value={entry.recipientRole || 'sender'}
                          onChange={(e) => updateStaffAction(item.key, { recipientRole: e.target.value })}
                          className="select select-bordered select-xs w-full text-[11px]"
                        >
                          <option value="sender">{getRecipientRoleLabel('sender', isRTL)}</option>
                          <option value="receiver">{getRecipientRoleLabel('receiver', isRTL)}</option>
                        </select>
                      </div>
                    )}

                    {item.key !== 'confirmed_resend' && (
                      <div>
                        <label className="text-[11px] font-bold text-base-content/60 block mb-1">
                          {t('wa_rule_template')}
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setPickingFor({
                              type: 'staff',
                              key: item.key,
                              rule: {
                                eventType: item.key,
                                recipientRole: entry.recipientRole || 'sender',
                                templateName: entry.templateName || '',
                                language: entry.language || 'en_US'
                              }
                            })
                          }
                          className="btn btn-outline btn-xs w-full justify-between font-mono text-[11px]"
                        >
                          <span className="truncate">{entry.templateName || (isRTL ? 'اختر قالباً' : 'Pick template')}</span>
                          <span className="badge badge-ghost badge-xs">{entry.language || 'en_US'}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-base-200 text-[11px]">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <AccessibleSwitch
                        checked={Boolean(entry.requiresReason)}
                        onChange={(val) => updateStaffAction(item.key, { requiresReason: val })}
                        ariaLabel={`${isRTL ? item.labelAr : item.labelEn} ${t('wa_rule_requires_reason')}`}
                        size="sm"
                      />
                      <span>{t('wa_rule_requires_reason')}</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <AccessibleSwitch
                        checked={Boolean(entry.allowQuietHoursException)}
                        onChange={(val) => updateStaffAction(item.key, { allowQuietHoursException: val })}
                        ariaLabel={`${isRTL ? item.labelAr : item.labelEn} quiet hours exception`}
                        size="sm"
                      />
                      <span>{isRTL ? 'استثناء الهدوء' : 'Quiet Exception'}</span>
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Other Message Families: Auth OTP, Billing, Support */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Authentication / OTP */}
        <div className="card bg-base-100 border border-base-200 shadow-sm" data-testid="family-auth-otp">
          <div className="card-body p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-base-200">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-lg">password</span>
                <h4 className="text-xs font-black uppercase text-base-content">{t('wa_policy_auth_otp')}</h4>
              </div>
              <AccessibleSwitch
                checked={authOtp.enabled !== false}
                onChange={(val) => updateNested('authOtpPolicy', { enabled: val })}
                ariaLabel={t('wa_policy_auth_otp')}
                size="sm"
              />
            </div>
            <div className="text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-base-content/70">{t('wa_rule_template')}</span>
                <span className="font-mono font-bold">{authOtp.templateName || 'otptargetlogin'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>{isRTL ? 'إرسال فوري (تجاوز ساعات الهدوء)' : 'Immediate Send (Bypass Quiet Hours)'}</span>
                <AccessibleSwitch
                  checked={authOtp.sendImmediately !== false}
                  onChange={(val) => updateNested('authOtpPolicy', { sendImmediately: val, bypassQuietHours: val })}
                  ariaLabel="OTP immediate send"
                  size="sm"
                />
              </div>
              <div className="flex items-center justify-between">
                <span>{isRTL ? 'إخفاء الرمز في السجلات' : 'Redact OTP in Logs & Previews'}</span>
                <AccessibleSwitch
                  checked={authOtp.redactInLogsAndPreviews !== false}
                  onChange={(val) => updateNested('authOtpPolicy', { redactInLogsAndPreviews: val })}
                  ariaLabel="Redact OTP"
                  size="sm"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Billing */}
        <div className="card bg-base-100 border border-base-200 shadow-sm" data-testid="family-billing">
          <div className="card-body p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-base-200">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-lg">receipt_long</span>
                <h4 className="text-xs font-black uppercase text-base-content">{t('wa_policy_billing')}</h4>
              </div>
              <AccessibleSwitch
                checked={billing.enabled !== false}
                onChange={(val) => updateNested('billingPolicy', { enabled: val })}
                ariaLabel={t('wa_policy_billing')}
                size="sm"
              />
            </div>
            <div className="text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-base-content/70">{isRTL ? 'قالب كشف الحساب' : 'Statement Template'}</span>
                <span className="font-mono font-bold">{billing.statementTemplateName || 'account_statement_v1'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-base-content/70">{isRTL ? 'قالب الفاتورة' : 'Invoice Template'}</span>
                <span className="font-mono font-bold">{billing.invoiceTemplateName || 'invoice_notification_v1'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>{isRTL ? 'تطبيق ساعات الهدوء (الكويت)' : 'Enforce Kuwait Quiet Hours'}</span>
                <AccessibleSwitch
                  checked={billing.quietHoursEnabled !== false}
                  onChange={(val) => updateNested('billingPolicy', { quietHoursEnabled: val })}
                  ariaLabel="Billing quiet hours"
                  size="sm"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Support Replies */}
        <div className="card bg-base-100 border border-base-200 shadow-sm" data-testid="family-support">
          <div className="card-body p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-base-200">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-lg">support</span>
                <h4 className="text-xs font-black uppercase text-base-content">{t('wa_policy_support')}</h4>
              </div>
              <AccessibleSwitch
                checked={support.enabled !== false}
                onChange={(val) => updateNested('supportPolicy', { enabled: val })}
                ariaLabel={t('wa_policy_support')}
                size="sm"
              />
            </div>
            <div className="text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span>{isRTL ? 'تطبيق نافذة 24 ساعة' : 'Enforce 24h Window'}</span>
                <AccessibleSwitch
                  checked={support.enforce24hWindow !== false}
                  onChange={(val) => updateNested('supportPolicy', { enforce24hWindow: val })}
                  ariaLabel="Enforce 24h window"
                  size="sm"
                />
              </div>
              <div className="flex items-center justify-between">
                <span>{isRTL ? 'السماح بالملاحظات الداخلية دائماً' : 'Allow Internal Notes Anytime'}</span>
                <AccessibleSwitch
                  checked={support.allowInternalNotesAnytime !== false}
                  onChange={(val) => updateNested('supportPolicy', { allowInternalNotesAnytime: val })}
                  ariaLabel="Allow internal notes"
                  size="sm"
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <TemplatePickerModal
        isOpen={Boolean(pickingFor)}
        rule={pickingFor?.rule}
        templates={templates}
        onClose={() => setPickingFor(null)}
        onApply={(updates) => {
          if (pickingFor?.type === 'staff') {
            updateStaffAction(pickingFor.key, {
              templateName: updates.templateName,
              language: updates.language
            });
          }
          setPickingFor(null);
        }}
        t={t}
        isRTL={isRTL}
      />
    </div>
  );
};

export default StaffAndMessageFamiliesSection;
