import React, { useCallback, useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useLanguage } from '../../../context/LanguageContext';
import { whatsappService } from '../../../services/api';
import { validateRuleVariables } from './constants';
import ConnectionSenderSection from './ConnectionSenderSection';
import ShipmentRulesSection from './ShipmentRulesSection';
import StaffAndMessageFamiliesSection from './StaffAndMessageFamiliesSection';
import OperationalControlsSection from './OperationalControlsSection';
import EffectivePolicyPreviewSection from './EffectivePolicyPreviewSection';
import ConfigRevisionsSection from './ConfigRevisionsSection';

export const WhatsAppSettingsWorkspace = () => {
  const { t, isRTL } = useLanguage();
  const { enqueueSnackbar } = useSnackbar();

  const [activeSection, setActiveSection] = useState('connection');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [versionConflict, setVersionConflict] = useState(null);

  const [config, setConfig] = useState(null);
  const [version, setVersion] = useState(1);
  const [rules, setRules] = useState([]);
  const [legacyConflicts, setLegacyConflicts] = useState([]);
  const [lastCheck, setLastCheck] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [revisions, setRevisions] = useState([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);

  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [changeSummary, setChangeSummary] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setVersionConflict(null);
    setSaveError(null);

    try {
      const data = await whatsappService.getSettings();
      if (!data || data.success === false || !data.config) {
        throw new Error(data?.error || 'Failed to load WhatsApp configuration');
      }

      setConfig({
        ...data.config,
        ...(data.operationalPolicies || {})
      });
      setVersion(data.version || data.config.version || 1);
      setRules(Array.isArray(data.normalizedRules) ? data.normalizedRules : Array.isArray(data.rules) ? data.rules : []);
      setLegacyConflicts(Array.isArray(data.legacyConflicts) ? data.legacyConflicts : []);
      setLastCheck(data.lastCheck || null);

      const [tplRes, revRes] = await Promise.allSettled([
        whatsappService.getTemplates(),
        whatsappService.getRevisions(25)
      ]);
      if (tplRes.status === 'fulfilled' && Array.isArray(tplRes.value?.templates)) {
        setTemplates(tplRes.value.templates);
      }
      if (revRes.status === 'fulfilled' && Array.isArray(revRes.value?.revisions)) {
        setRevisions(revRes.value.revisions);
      }
    } catch (err) {
      // CRITICAL: Never fall back to enabled default rules on API error
      setConfig(null);
      setRules([]);
      setLegacyConflicts([]);
      setLoadError(err?.response?.data?.error || err?.message || 'Failed to load WhatsApp configuration');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const refreshRevisions = async () => {
    setLoadingRevisions(true);
    try {
      const res = await whatsappService.getRevisions(25);
      if (Array.isArray(res?.revisions)) {
        setRevisions(res.revisions);
      }
    } catch {
      // ignore non-fatal revision refresh error
    } finally {
      setLoadingRevisions(false);
    }
  };

  const handleValidateCredentials = async () => {
    if (!config) return;
    setValidating(true);
    setValidationResult(null);
    try {
      const res = await whatsappService.validateCredentials({ config });
      setValidationResult(res);
    } catch (err) {
      setValidationResult({
        valid: false,
        checks: [
          {
            provider: config.provider || 'UNKNOWN',
            ok: false,
            message: err?.response?.data?.error || err?.message || t('wa_credentials_invalid')
          }
        ]
      });
    } finally {
      setValidating(false);
    }
  };

  const handleRuleChange = (index, patch) => {
    setRules((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], ...patch };
      return next;
    });
  };

  const validateBeforeSave = () => {
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (!rule.templateName) {
        return isRTL
          ? `القاعدة "${rule.eventType}" مفعلة بدون قالب معتمد.`
          : `Enabled rule "${rule.eventType}" must have an approved template selected.`;
      }
      const tpl = templates.find((item) => item.name === rule.templateName);
      if (tpl) {
        const check = validateRuleVariables(rule, tpl);
        if (!check.valid) {
          return isRTL
            ? `القاعدة "${rule.eventType}" تفتقد متغيرات مطلوبة: ${check.missing.join(', ')}`
            : `Rule "${rule.eventType}" is missing required variable mappings: ${check.missing.join(', ')}`;
        }
      }
    }
    return null;
  };

  const handleSave = async () => {
    if (!config) return;
    setSaveError(null);
    setVersionConflict(null);

    const validationMsg = validateBeforeSave();
    if (validationMsg) {
      setSaveError(validationMsg);
      return;
    }

    setSaving(true);
    try {
      const payload = {
        expectedVersion: version,
        changeSummary: changeSummary.trim() || undefined,
        config: {
          ...config,
          autoDeleteEnabled: false // Locked pending compliance review
        },
        rules
      };
      const res = await whatsappService.updateSettings(payload);
      if (!res || res.success === false) {
        throw new Error(res?.error || t('wa_save_error'));
      }
      setConfig({
        ...res.config,
        ...(res.operationalPolicies || {})
      });
      setVersion(res.version || res.config?.version || version + 1);
      setRules(Array.isArray(res.normalizedRules) ? res.normalizedRules : Array.isArray(res.rules) ? res.rules : rules);
      setLegacyConflicts(Array.isArray(res.legacyConflicts) ? res.legacyConflicts : []);
      setLastCheck(res.lastCheck || lastCheck);
      setChangeSummary('');
      enqueueSnackbar(t('wa_save_success'), { variant: 'success' });
      refreshRevisions();
    } catch (err) {
      const status = err?.response?.status;
      const code = err?.response?.data?.code;
      if (status === 409 || code === 'VERSION_CONFLICT') {
        setVersionConflict({
          currentVersion: err?.response?.data?.currentVersion,
          message: err?.response?.data?.error || t('wa_version_conflict_desc')
        });
      } else {
        const msg = err?.response?.data?.error || err?.message || t('wa_save_error');
        setSaveError(msg);
        enqueueSnackbar(msg, { variant: 'error' });
      }
    } finally {
      setSaving(false);
    }
  };

  const subTabs = [
    { id: 'connection', label: t('wa_tab_connection'), icon: 'hub' },
    { id: 'rules', label: t('wa_tab_rules'), icon: 'rule' },
    { id: 'families', label: t('wa_tab_policies'), icon: 'admin_panel_settings' },
    { id: 'operations', label: t('wa_tab_operations'), icon: 'tune' },
    { id: 'preview', label: t('wa_tab_preview'), icon: 'policy' },
    { id: 'revisions', label: t('wa_tab_revisions'), icon: 'history' }
  ];

  if (loading) {
    return (
      <div
        dir={isRTL ? 'rtl' : 'ltr'}
        data-testid="whatsapp-settings-loading"
        className="card bg-base-100 border border-base-200 shadow-sm p-8 flex flex-col items-center justify-center gap-3"
      >
        <span className="loading loading-spinner loading-md text-primary" />
        <p className="text-xs font-bold text-base-content/70">{t('wa_loading')}</p>
      </div>
    );
  }

  if (loadError || !config) {
    return (
      <div
        dir={isRTL ? 'rtl' : 'ltr'}
        data-testid="whatsapp-settings-error"
        className="card bg-base-100 border border-error/40 shadow-sm p-6 space-y-4"
      >
        <div className="alert alert-error rounded-xl text-xs">
          <span className="material-symbols-outlined text-lg">error</span>
          <div>
            <div className="font-bold">
              {isRTL ? 'تعذر تحميل إعدادات واتساب' : 'Failed to load WhatsApp settings'}
            </div>
            <div>{loadError}</div>
          </div>
        </div>
        <div>
          <button
            type="button"
            data-testid="retry-load-whatsapp-btn"
            onClick={loadAll}
            className="btn btn-outline btn-sm font-bold text-xs gap-1.5"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            <span>{t('wa_reload_latest')}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div dir={isRTL ? 'rtl' : 'ltr'} className="space-y-5 overflow-x-hidden" data-testid="whatsapp-settings-workspace">
      {/* Header & Save Bar */}
      <div className="card bg-base-100 border border-base-200 shadow-sm">
        <div className="card-body p-4 sm:p-6 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="material-symbols-outlined text-primary text-2xl">chat</span>
                <h2 className="text-base sm:text-lg font-black text-base-content">{t('wa_settings_title')}</h2>
                <span className="badge badge-ghost badge-sm font-mono">v{version}</span>
              </div>
              <p className="text-xs text-base-content/60">{t('wa_settings_subtitle')}</p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                data-testid="change-summary-input"
                value={changeSummary}
                onChange={(e) => setChangeSummary(e.target.value)}
                placeholder={t('wa_change_summary_label')}
                className="input input-bordered input-sm text-xs sm:w-56"
              />
              <button
                type="button"
                onClick={loadAll}
                disabled={saving}
                className="btn btn-outline btn-sm font-bold text-xs gap-1.5"
              >
                <span className="material-symbols-outlined text-base">refresh</span>
                <span>{isRTL ? 'تحديث' : 'Refresh'}</span>
              </button>
              <button
                type="button"
                data-testid="save-whatsapp-btn"
                onClick={handleSave}
                disabled={saving}
                className="btn btn-primary btn-sm font-bold text-xs gap-1.5"
              >
                {saving ? <span className="loading loading-spinner loading-xs" /> : <span className="material-symbols-outlined text-base">save</span>}
                <span>{saving ? t('wa_saving') : t('wa_save_settings')}</span>
              </button>
            </div>
          </div>

          {/* 409 Version Conflict Banner */}
          {versionConflict && (
            <div
              data-testid="version-conflict-banner"
              className="alert alert-error rounded-xl text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
            >
              <div className="space-y-0.5">
                <div className="font-black flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-base">sync_problem</span>
                  <span>{t('wa_version_conflict_title')}</span>
                  {versionConflict.currentVersion && (
                    <span className="badge badge-outline badge-xs font-mono">v{versionConflict.currentVersion}</span>
                  )}
                </div>
                <p>{versionConflict.message}</p>
              </div>
              <button
                type="button"
                data-testid="reload-latest-settings-btn"
                onClick={loadAll}
                className="btn btn-sm btn-outline bg-base-100 text-error font-bold shrink-0"
              >
                {t('wa_reload_latest')}
              </button>
            </div>
          )}

          {saveError && (
            <div className="alert alert-error py-2 text-xs rounded-xl" data-testid="whatsapp-save-error">
              <span className="material-symbols-outlined text-base">error</span>
              <span>{saveError}</span>
            </div>
          )}

          {/* Sub-tabs */}
          <div
            role="tablist"
            aria-label={t('wa_settings_title')}
            className="flex flex-wrap gap-1.5 pt-2 border-t border-base-200"
          >
            {subTabs.map((tab) => {
              const active = activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`wa-subtab-${tab.id}`}
                  onClick={() => setActiveSection(tab.id)}
                  className={`btn btn-xs sm:btn-sm gap-1.5 font-bold ${
                    active ? 'btn-primary' : 'btn-ghost text-base-content/70'
                  }`}
                >
                  <span className="material-symbols-outlined text-sm">{tab.icon}</span>
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Active Section */}
      {activeSection === 'connection' && (
        <ConnectionSenderSection
          config={config}
          onChange={setConfig}
          lastCheck={lastCheck}
          onValidateCredentials={handleValidateCredentials}
          validating={validating}
          validationResult={validationResult}
          t={t}
          isRTL={isRTL}
        />
      )}

      {activeSection === 'rules' && (
        <ShipmentRulesSection
          rules={rules}
          legacyConflicts={legacyConflicts}
          templates={templates}
          onRuleChange={handleRuleChange}
          onResolveLegacyConflicts={handleSave}
          t={t}
          isRTL={isRTL}
        />
      )}

      {activeSection === 'families' && (
        <StaffAndMessageFamiliesSection
          config={config}
          templates={templates}
          onChange={setConfig}
          t={t}
          isRTL={isRTL}
        />
      )}

      {activeSection === 'operations' && (
        <OperationalControlsSection
          config={config}
          onChange={setConfig}
          t={t}
          isRTL={isRTL}
        />
      )}

      {activeSection === 'preview' && (
        <EffectivePolicyPreviewSection t={t} isRTL={isRTL} />
      )}

      {activeSection === 'revisions' && (
        <ConfigRevisionsSection
          revisions={revisions}
          loading={loadingRevisions}
          onRefresh={refreshRevisions}
          t={t}
          isRTL={isRTL}
        />
      )}
    </div>
  );
};

export default WhatsAppSettingsWorkspace;
