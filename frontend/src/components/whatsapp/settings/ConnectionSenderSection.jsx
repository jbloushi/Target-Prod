import React, { useState } from 'react';
import { PROVIDERS, FALLBACK_PROVIDERS } from './constants';
import AccessibleSwitch from './AccessibleSwitch';

export const ConnectionSenderSection = ({
  config,
  onChange,
  lastCheck,
  onValidateCredentials,
  validating,
  validationResult,
  t,
  isRTL
}) => {
  const [showApiKey, setShowApiKey] = useState(false);
  const [showChatwootToken, setShowChatwootToken] = useState(false);

  const updateField = (field, value) => {
    onChange({ ...config, [field]: value });
  };

  const formattedLastCheck = lastCheck?.checkedAt
    ? new Date(lastCheck.checkedAt).toLocaleString(isRTL ? 'ar-KW' : 'en-US')
    : (isRTL ? 'غير متوفر' : 'Not recorded');

  return (
    <div className="space-y-5" data-testid="section-connection-sender">
      {/* Status & Validation Header Card */}
      <div className="card bg-base-100 border border-base-200 shadow-sm">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-3 border-b border-base-200">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="material-symbols-outlined text-primary text-xl">verified_user</span>
                <h3 className="text-sm font-black uppercase tracking-wider text-base-content">
                  {t('wa_tab_connection')}
                </h3>
                <span
                  className={`badge badge-sm font-bold ${
                    config.enabled ? 'badge-success' : 'badge-ghost'
                  }`}
                >
                  {config.enabled
                    ? (isRTL ? 'مفعل' : 'Enabled')
                    : (isRTL ? 'معطل' : 'Disabled')}
                </span>
              </div>
              <p className="text-xs text-base-content/60">
                {isRTL
                  ? `آخر فحص/تحديث للنسخة v${lastCheck?.version || config.version || 1}: ${formattedLastCheck}`
                  : `Last check / config v${lastCheck?.version || config.version || 1}: ${formattedLastCheck}`}
              </p>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-2 bg-base-200/50 px-3 py-1.5 rounded-lg border border-base-200">
                <span className="text-xs font-bold text-base-content">
                  {isRTL ? 'تفعيل واتساب' : 'Master Enable'}
                </span>
                <AccessibleSwitch
                  checked={Boolean(config.enabled)}
                  onChange={(val) => updateField('enabled', val)}
                  ariaLabel={isRTL ? 'تفعيل إشعارات واتساب' : 'Enable WhatsApp messaging'}
                  testId="wa-master-enabled-switch"
                  size="sm"
                />
              </div>

              <button
                type="button"
                data-testid="validate-credentials-btn"
                onClick={onValidateCredentials}
                disabled={validating}
                className="btn btn-outline btn-primary btn-sm font-bold text-xs gap-1.5"
              >
                {validating ? (
                  <span className="loading loading-spinner loading-xs" />
                ) : (
                  <span className="material-symbols-outlined text-base">fact_check</span>
                )}
                <span>{validating ? t('wa_validating_credentials') : t('wa_validate_credentials')}</span>
              </button>
            </div>
          </div>

          {validationResult && (
            <div
              data-testid="validation-result-banner"
              className={`alert text-xs rounded-xl flex flex-col items-start gap-2 ${
                validationResult.valid ? 'alert-success' : 'alert-error'
              }`}
            >
              <div className="flex items-center gap-2 font-bold">
                <span className="material-symbols-outlined text-base">
                  {validationResult.valid ? 'check_circle' : 'error'}
                </span>
                <span>
                  {validationResult.valid
                    ? t('wa_credentials_valid')
                    : t('wa_credentials_invalid')}
                </span>
              </div>
              {Array.isArray(validationResult.checks) && validationResult.checks.length > 0 && (
                <ul className="space-y-1 w-full ps-6 list-disc">
                  {validationResult.checks.map((chk, i) => (
                    <li key={i} className="font-mono text-[11px]">
                      <strong>{chk.provider}:</strong> {chk.message || (chk.ok ? 'OK' : chk.code)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Provider & Bound Sender Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label htmlFor="wa-provider-select" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_provider_mode')}
              </label>
              <select
                id="wa-provider-select"
                data-testid="provider-mode-select"
                value={config.provider || 'CHATWOOT'}
                onChange={(e) => updateField('provider', e.target.value)}
                className="select select-bordered select-sm w-full text-xs font-semibold"
              >
                {PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {isRTL ? p.labelAr : p.labelEn}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-fallback-provider-select" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'المزود البديل (Fallback)' : 'Fallback Provider'}
              </label>
              <select
                id="wa-fallback-provider-select"
                data-testid="fallback-provider-select"
                value={config.fallbackProvider || 'NONE'}
                onChange={(e) => updateField('fallbackProvider', e.target.value)}
                className="select select-bordered select-sm w-full text-xs font-semibold"
              >
                {FALLBACK_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {isRTL ? p.labelAr : p.labelEn}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-default-language" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_default_language')}
              </label>
              <select
                id="wa-default-language"
                data-testid="default-language-select"
                value={config.defaultLanguage || 'en_US'}
                onChange={(e) => updateField('defaultLanguage', e.target.value)}
                className="select select-bordered select-sm w-full text-xs font-semibold"
              >
                <option value="en_US">English (en_US)</option>
                <option value="ar">العربية (ar)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-expected-sender-phone" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_expected_sender_phone')}
              </label>
              <input
                id="wa-expected-sender-phone"
                type="text"
                dir="ltr"
                data-testid="expected-sender-phone-input"
                value={config.expectedSenderPhone || ''}
                onChange={(e) => updateField('expectedSenderPhone', e.target.value)}
                placeholder="+96596749435"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-expected-sender-id" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_expected_sender_id')}
              </label>
              <input
                id="wa-expected-sender-id"
                type="text"
                dir="ltr"
                data-testid="expected-sender-id-input"
                value={config.expectedSenderId || ''}
                onChange={(e) => updateField('expectedSenderId', e.target.value)}
                placeholder="sender-channel-id"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-expected-inbox-id" className="text-xs font-bold text-base-content/70 uppercase">
                {t('wa_expected_inbox_id')}
              </label>
              <input
                id="wa-expected-inbox-id"
                type="text"
                dir="ltr"
                data-testid="expected-inbox-id-input"
                value={config.expectedSenderInboxId || ''}
                onChange={(e) => updateField('expectedSenderInboxId', e.target.value)}
                placeholder="2"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Chatwoot / Inbox Credentials Card */}
      <div className="card bg-base-100 border border-base-200 shadow-sm" data-testid="card-chatwoot-credentials">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-base-200">
            <span className="material-symbols-outlined text-primary text-xl">support_agent</span>
            <h4 className="text-sm font-black uppercase tracking-wider text-base-content">
              {isRTL ? 'بيانات اعتماد صندوق الوارد (Chatwoot Inbox)' : 'Chatwoot Inbox Credentials'}
            </h4>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1">
              <label htmlFor="chatwoot-base-url" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'عنوان المنصة' : 'Base URL'}
              </label>
              <input
                id="chatwoot-base-url"
                type="text"
                dir="ltr"
                data-testid="chatwoot-base-url-input"
                value={config.chatwootBaseUrl || ''}
                onChange={(e) => updateField('chatwootBaseUrl', e.target.value)}
                placeholder="https://inbox.mawthook.io"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="chatwoot-account-id" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'معرف الحساب' : 'Account ID'}
              </label>
              <input
                id="chatwoot-account-id"
                type="text"
                dir="ltr"
                data-testid="chatwoot-account-id-input"
                value={config.chatwootAccountId || ''}
                onChange={(e) => updateField('chatwootAccountId', e.target.value)}
                placeholder="1"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="chatwoot-inbox-id" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'معرف صندوق الوارد' : 'Inbox ID'}
              </label>
              <input
                id="chatwoot-inbox-id"
                type="text"
                dir="ltr"
                data-testid="chatwoot-inbox-id-input"
                value={config.chatwootInboxId || ''}
                onChange={(e) => updateField('chatwootInboxId', e.target.value)}
                placeholder="2"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="chatwoot-api-token" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'رمز API السري' : 'API Access Token'}
              </label>
              <div className="relative">
                <input
                  id="chatwoot-api-token"
                  type={showChatwootToken ? 'text' : 'password'}
                  dir="ltr"
                  data-testid="chatwoot-token-input"
                  value={config.chatwootApiToken || ''}
                  onChange={(e) => updateField('chatwootApiToken', e.target.value)}
                  placeholder="••••••••"
                  className="input input-bordered input-sm w-full font-mono text-xs pe-8"
                />
                <button
                  type="button"
                  data-testid="toggle-chatwoot-token"
                  onClick={() => setShowChatwootToken(!showChatwootToken)}
                  aria-label={showChatwootToken ? 'Hide token' : 'Show token'}
                  className="absolute inset-y-0 end-0 pe-2.5 flex items-center text-base-content/50 hover:text-base-content"
                >
                  <span className="material-symbols-outlined text-sm">
                    {showChatwootToken ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Gateway / Meta / Evolution Credentials Card */}
      <div className="card bg-base-100 border border-base-200 shadow-sm" data-testid="card-whatsapp-provider">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-base-200">
            <span className="material-symbols-outlined text-primary text-xl">hub</span>
            <h4 className="text-sm font-black uppercase tracking-wider text-base-content">
              {isRTL ? 'بوابة الرسائل وميتا (Gateway / Meta / Evolution)' : 'Gateway, Meta & Evolution Endpoint'}
            </h4>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label htmlFor="wa-service-url" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'عنوان الخدمة' : 'Service URL'}
              </label>
              <input
                id="wa-service-url"
                type="text"
                dir="ltr"
                data-testid="service-url-input"
                value={config.serviceUrl || ''}
                onChange={(e) => updateField('serviceUrl', e.target.value)}
                placeholder="https://msg.target-kw.com"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-phone-id" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'معرف الهاتف (Phone ID)' : 'Phone ID'}
              </label>
              <input
                id="wa-phone-id"
                type="text"
                dir="ltr"
                data-testid="phone-id-input"
                value={config.phoneId || ''}
                onChange={(e) => updateField('phoneId', e.target.value)}
                placeholder="10928348912"
                className="input input-bordered input-sm w-full font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="wa-api-key" className="text-xs font-bold text-base-content/70 uppercase">
                {isRTL ? 'مفتاح API' : 'API Key'}
              </label>
              <div className="relative">
                <input
                  id="wa-api-key"
                  type={showApiKey ? 'text' : 'password'}
                  dir="ltr"
                  data-testid="api-key-input"
                  value={config.apiKey || ''}
                  onChange={(e) => updateField('apiKey', e.target.value)}
                  placeholder="••••••••"
                  className="input input-bordered input-sm w-full font-mono text-xs pe-8"
                />
                <button
                  type="button"
                  data-testid="toggle-api-key"
                  onClick={() => setShowApiKey(!showApiKey)}
                  aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                  className="absolute inset-y-0 end-0 pe-2.5 flex items-center text-base-content/50 hover:text-base-content"
                >
                  <span className="material-symbols-outlined text-sm">
                    {showApiKey ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ConnectionSenderSection;
