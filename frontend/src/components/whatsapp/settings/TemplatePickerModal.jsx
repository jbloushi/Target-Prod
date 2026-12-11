import React, { useEffect, useMemo, useState } from 'react';
import {
  checkTemplateCompatibility,
  getEventLabel,
  getRecipientRoleLabel,
  getVariableSourceLabel
} from './constants';

export const TemplatePickerModal = ({
  isOpen,
  rule,
  templates = [],
  onApply,
  onClose,
  t,
  isRTL
}) => {
  const [search, setSearch] = useState('');
  const [selectedTemplateName, setSelectedTemplateName] = useState(rule?.templateName || '');
  const [selectedLanguage, setSelectedLanguage] = useState(rule?.language || 'en_US');
  const [variableMappings, setVariableMappings] = useState(() => ({
    ...(rule?.variableMappings || {})
  }));
  const [validationError, setValidationError] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedTemplateName(rule?.templateName || '');
      setSelectedLanguage(rule?.language || 'en_US');
      setVariableMappings({ ...(rule?.variableMappings || {}) });
      setValidationError(null);
    }
  }, [isOpen, rule]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (!q) return true;
      return (
        String(tpl.name || '').toLowerCase().includes(q) ||
        String(tpl.category || '').toLowerCase().includes(q)
      );
    });
  }, [templates, search]);

  const activeTemplate = useMemo(
    () => templates.find((tpl) => tpl.name === selectedTemplateName) || null,
    [templates, selectedTemplateName]
  );

  if (!isOpen) return null;

  const compatibility = activeTemplate
    ? checkTemplateCompatibility(activeTemplate, rule)
    : { compatible: false, issues: ['No template selected'] };

  const allVariables = activeTemplate
    ? [
        ...(Array.isArray(activeTemplate.headerVariables) ? activeTemplate.headerVariables : []).map((v) => ({
          ...v,
          slotType: 'header'
        })),
        ...(Array.isArray(activeTemplate.requiredVariables) ? activeTemplate.requiredVariables : []).map((v) => ({
          ...v,
          slotType: 'body'
        }))
      ]
    : [];

  const handleSelectTemplate = (tpl) => {
    setSelectedTemplateName(tpl.name);
    setValidationError(null);
    const langs = Array.isArray(tpl.languages) ? tpl.languages : ['en_US'];
    if (!langs.includes(selectedLanguage)) {
      setSelectedLanguage(langs[0] || 'en_US');
    }
    const nextMappings = { ...variableMappings };
    const vars = [
      ...(Array.isArray(tpl.headerVariables) ? tpl.headerVariables : []),
      ...(Array.isArray(tpl.requiredVariables) ? tpl.requiredVariables : [])
    ];
    for (const v of vars) {
      if (!nextMappings[v.key] && v.defaultSource) {
        nextMappings[v.key] = v.defaultSource;
      }
    }
    setVariableMappings(nextMappings);
  };

  const handleApply = () => {
    if (!activeTemplate) {
      setValidationError(isRTL ? 'يرجى اختيار قالب معتمد' : 'Please select an approved template.');
      return;
    }
    for (const v of allVariables) {
      const value = variableMappings[v.key] || v.defaultSource || '';
      if (v.required && !value) {
        setValidationError(
          isRTL
            ? `المتغير المطلوب "${v.label || v.key}" غير محدد`
            : `Required variable "${v.label || v.key}" must be mapped.`
        );
        return;
      }
      if (Array.isArray(v.forbiddenSourcePrefixes)) {
        const forbidden = v.forbiddenSourcePrefixes.find((prefix) => value.startsWith(prefix));
        if (forbidden) {
          setValidationError(
            isRTL
              ? `المتغير "${v.label || v.key}" لا يمكن ربطه بمصدر "${forbidden}"`
              : `Variable "${v.label || v.key}" cannot use source "${value}".`
          );
          return;
        }
      }
    }
    const resolvedMappings = {};
    for (const v of allVariables) {
      resolvedMappings[v.key] = variableMappings[v.key] || v.defaultSource;
    }
    onApply({
      templateName: activeTemplate.name,
      language: selectedLanguage,
      variableMappings: resolvedMappings
    });
  };

  const bodyText =
    activeTemplate?.body?.[selectedLanguage] ||
    activeTemplate?.body?.en_US ||
    activeTemplate?.body?.ar ||
    '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={t('wa_templates_title')}
      data-testid="template-picker-modal"
    >
      <div className="bg-base-100 rounded-2xl border border-base-200 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-base-200">
          <div>
            <h3 className="text-base font-black text-base-content">{t('wa_templates_title')}</h3>
            {rule && (
              <p className="text-xs text-base-content/60">
                {getEventLabel(rule.eventType, isRTL)} · {getRecipientRoleLabel(rule.recipientRole, isRTL)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            data-testid="close-template-picker-btn"
            aria-label={isRTL ? 'إغلاق' : 'Close'}
            className="btn btn-ghost btn-sm btn-circle"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Approved Templates List */}
          <div className="lg:col-span-5 space-y-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isRTL ? 'ابحث في القوالب المعتمدة...' : 'Search approved templates...'}
              data-testid="template-search-input"
              className="input input-bordered input-sm w-full text-xs"
            />
            {filteredTemplates.length === 0 ? (
              <div className="p-4 text-center text-xs text-base-content/60 bg-base-200/40 rounded-xl">
                {t('wa_empty_templates')}
              </div>
            ) : (
              <div className="space-y-2 max-h-[50vh] overflow-y-auto pe-1">
                {filteredTemplates.map((tpl) => {
                  const isSelected = tpl.name === selectedTemplateName;
                  const compat = rule ? checkTemplateCompatibility(tpl, rule) : { compatible: true };
                  return (
                    <button
                      key={tpl.name}
                      type="button"
                      data-testid={`template-option-${tpl.name}`}
                      onClick={() => handleSelectTemplate(tpl)}
                      className={`w-full text-start p-3 rounded-xl border transition-colors ${
                        isSelected
                          ? 'border-primary bg-primary/5'
                          : 'border-base-200 hover:border-base-300 bg-base-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-base-content break-all">
                          {tpl.name}
                        </span>
                        <span className="badge badge-success badge-xs font-bold">
                          {tpl.status || 'APPROVED'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                        <span className="badge badge-ghost badge-xs">{tpl.category || 'UTILITY'}</span>
                        {(tpl.languages || []).map((l) => (
                          <span key={l} className="badge badge-outline badge-xs font-mono">
                            {l}
                          </span>
                        ))}
                        {!compat.compatible && (
                          <span className="badge badge-warning badge-xs">
                            {isRTL ? 'توافق محدود' : 'Limited compatibility'}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Selected Template Details & Variable Mappings */}
          <div className="lg:col-span-7 space-y-4">
            {!activeTemplate ? (
              <div className="p-6 text-center text-xs text-base-content/60 border border-dashed border-base-300 rounded-xl">
                {isRTL ? 'اختر قالباً من القائمة لعرض نصه ومتغيراته.' : 'Select an approved template to inspect its body and map variables.'}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-base-200">
                  <div>
                    <div className="font-mono text-sm font-black text-base-content">{activeTemplate.name}</div>
                    <div className="text-[11px] text-base-content/60">
                      {t('wa_template_status')}: <span className="font-bold text-success">{activeTemplate.status}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <label htmlFor="picker-template-lang" className="text-xs font-bold text-base-content/70">
                      {t('wa_template_language')}
                    </label>
                    <select
                      id="picker-template-lang"
                      data-testid="picker-language-select"
                      value={selectedLanguage}
                      onChange={(e) => setSelectedLanguage(e.target.value)}
                      className="select select-bordered select-xs font-mono"
                    >
                      {(activeTemplate.languages || ['en_US']).map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {!compatibility.compatible && (
                  <div className="alert alert-warning py-2 text-xs rounded-xl">
                    <span className="material-symbols-outlined text-base">warning</span>
                    <span>{compatibility.issues.join(' · ')}</span>
                  </div>
                )}

                {/* Body & Buttons */}
                <div className="space-y-2">
                  <div className="text-xs font-bold text-base-content/70 uppercase">{t('wa_template_body')}</div>
                  <pre className="p-3 rounded-xl bg-base-200/50 border border-base-200 text-xs whitespace-pre-wrap font-sans leading-relaxed">
                    {bodyText}
                  </pre>
                  {Array.isArray(activeTemplate.buttons) && activeTemplate.buttons.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-base-content/70 uppercase">{t('wa_template_buttons')}</div>
                      <div className="flex flex-wrap gap-2">
                        {activeTemplate.buttons.map((btn, idx) => (
                          <span key={idx} className="badge badge-outline badge-sm gap-1">
                            <span className="font-mono text-[10px]">{btn.type}</span>
                            <span>{btn.text}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Variable Mappings */}
                <div className="space-y-2">
                  <div className="text-xs font-bold text-base-content/70 uppercase">{t('wa_variable_mappings')}</div>
                  {allVariables.length === 0 ? (
                    <p className="text-xs text-base-content/60">
                      {isRTL ? 'لا يتطلب هذا القالب متغيرات.' : 'This template has no required variables.'}
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {allVariables.map((v) => {
                        const allowed = (activeTemplate.allowedVariableSources || [v.defaultSource].filter(Boolean)).filter(
                          (src) => !Array.isArray(v.forbiddenSourcePrefixes) || !v.forbiddenSourcePrefixes.some((p) => src.startsWith(p))
                        );
                        const currentSource = variableMappings[v.key] || v.defaultSource || '';
                        return (
                          <div
                            key={`${v.slotType}-${v.index}-${v.key}`}
                            className="p-2.5 rounded-xl border border-base-200 bg-base-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-base-content">
                                {v.slotType === 'header' ? 'Header' : 'Body'} {`{{${v.index}}}`} · {v.label || v.key}
                                {v.required && <span className="text-error ms-1">*</span>}
                              </div>
                              <div className="text-[11px] text-base-content/50 font-mono">{v.key}</div>
                            </div>
                            <select
                              aria-label={`${t('wa_variable_source')} ${v.label || v.key}`}
                              data-testid={`variable-mapping-select-${v.key}`}
                              value={currentSource}
                              onChange={(e) =>
                                setVariableMappings((prev) => ({
                                  ...prev,
                                  [v.key]: e.target.value
                                }))
                              }
                              className="select select-bordered select-xs w-full sm:w-64 text-xs"
                            >
                              <option value="">{isRTL ? '-- اختر المصدر --' : '-- Select source --'}</option>
                              {allowed.map((src) => (
                                <option key={src} value={src}>
                                  {getVariableSourceLabel(src, isRTL)} ({src})
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {validationError && (
                  <div className="alert alert-error py-2 text-xs rounded-xl" data-testid="template-picker-error">
                    <span>{validationError}</span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-base-200 bg-base-200/30">
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm text-xs">
            {t('wa_presend_cancel_btn')}
          </button>
          <button
            type="button"
            data-testid="apply-template-mapping-btn"
            onClick={handleApply}
            className="btn btn-primary btn-sm text-xs font-bold"
          >
            {isRTL ? 'تطبيق القالب والمتغيرات' : 'Apply Template & Mapping'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default TemplatePickerModal;
