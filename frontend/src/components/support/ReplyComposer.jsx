import React, { useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useSupportChat } from '../../context/SupportChatContext';
import {
    KUWAIT_QUIET_HOURS_WINDOW,
    canUserBypassQuietHours,
    isKuwaitQuietHoursNow
} from '../../utils/kuwaitQuietHours';

const FALLBACK_APPROVED_TEMPLATES = [
    {
        name: 'customer_inquiry_start',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        headerText: '',
        bodyText: 'Hello {{1}}, we are contacting you regarding your Target Logistics shipment {{2}}. How can we assist you today?',
        footerText: '',
        headerFields: [],
        bodyFields: [
            { index: 1, key: 'customer', label: 'Customer name', placeholder: '{{1}}', hint: 'contact' },
            { index: 2, key: 'shipment', label: 'Shipment number', placeholder: '{{2}}', hint: 'tracking' }
        ],
        buttonFields: []
    },
    {
        name: 'location_request_v1',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        headerText: '',
        bodyText: 'Hello {{1}}, your shipment {{2}} is out for delivery. Please tap below to confirm your exact delivery map pin location.',
        footerText: '',
        headerFields: [],
        bodyFields: [
            { index: 1, key: 'customer', label: 'Customer name', placeholder: '{{1}}', hint: 'contact' },
            { index: 2, key: 'shipment', label: 'Shipment number', placeholder: '{{2}}', hint: 'tracking' }
        ],
        buttonFields: []
    },
    {
        name: 'payment_request_v1',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        headerText: '',
        bodyText: 'Hello {{1}}, your invoice for shipment {{2}} is ready (Amount: {{3}}). Please complete payment via our secure portal: {{4}}',
        footerText: '',
        headerFields: [],
        bodyFields: [
            { index: 1, key: 'customer', label: 'Customer name', placeholder: '{{1}}', hint: 'contact' },
            { index: 2, key: 'shipment', label: 'Shipment number', placeholder: '{{2}}', hint: 'tracking' },
            { index: 3, key: 'amount', label: 'Amount due (KWD)', placeholder: '{{3}}', hint: 'amount' },
            { index: 4, key: 'paymentUrl', label: 'Payment URL', placeholder: '{{4}}', hint: 'paymentUrl' }
        ],
        buttonFields: []
    },
    {
        name: 'target_documents_needed',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        headerText: '',
        bodyText: 'Dear {{1}}, customs clearance for shipment {{2}} requires a copy of your Civil ID. Please share a photo or scan.',
        footerText: '',
        headerFields: [],
        bodyFields: [
            { index: 1, key: 'customer', label: 'Customer name', placeholder: '{{1}}', hint: 'contact' },
            { index: 2, key: 'shipment', label: 'Shipment number', placeholder: '{{2}}', hint: 'tracking' }
        ],
        buttonFields: []
    },
    {
        name: 'target_shipment_out_for_delivery',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        headerText: '',
        bodyText: 'Hello {{1}}, parcel {{2}} is with your courier {{3}} and out for delivery today to {{4}}.',
        footerText: '',
        headerFields: [],
        bodyFields: [
            { index: 1, key: 'customer', label: 'Customer name', placeholder: '{{1}}', hint: 'contact' },
            { index: 2, key: 'shipment', label: 'Shipment number', placeholder: '{{2}}', hint: 'tracking' },
            { index: 3, key: 'courier', label: 'Courier', placeholder: '{{3}}', hint: 'text' },
            { index: 4, key: 'destination', label: 'Destination', placeholder: '{{4}}', hint: 'destination' }
        ],
        buttonFields: []
    },
    {
        name: 'target_delivery_attempt',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        headerText: '',
        bodyText: 'Hello {{1}}, we attempted delivery of {{2}} today but could not reach you. Please reply to reschedule delivery.',
        footerText: '',
        headerFields: [],
        bodyFields: [
            { index: 1, key: 'customer', label: 'Customer name', placeholder: '{{1}}', hint: 'contact' },
            { index: 2, key: 'shipment', label: 'Shipment number', placeholder: '{{2}}', hint: 'tracking' }
        ],
        buttonFields: []
    },
    {
        name: 'target_customs_exception_hold',
        language: 'en_US',
        category: 'UTILITY',
        status: 'APPROVED',
        headerText: '',
        bodyText: 'Notice: Shipment {{1}} is currently on hold at customs clearance in {{2}}. Reason: {{3}}.',
        footerText: '',
        headerFields: [],
        bodyFields: [
            { index: 1, key: 'shipment', label: 'Shipment number', placeholder: '{{1}}', hint: 'tracking' },
            { index: 2, key: 'location', label: 'Customs location', placeholder: '{{2}}', hint: 'destination' },
            { index: 3, key: 'reason', label: 'Hold reason', placeholder: '{{3}}', hint: 'text' }
        ],
        buttonFields: []
    }
];

function formatDestination(dest) {
    if (!dest) return '';
    if (typeof dest === 'string') return dest;
    if (typeof dest === 'object') {
        return [dest.area, dest.city, dest.country].filter(Boolean).join(', ') || dest.address || '';
    }
    return String(dest);
}

function inferFieldHint(field, fallbackIndex) {
    if (field?.hint) return field.hint;
    const probe = `${field?.key || ''} ${field?.label || ''} ${field?.url || ''}`.toLowerCase();
    if (probe.includes('pay') || probe.includes('checkout') || probe.includes('invoice')) return 'paymentUrl';
    if (probe.includes('location') || probe.includes('pin') || probe.includes('gps')) return 'locationUrl';
    if (probe.includes('track_url') || probe.includes('trackingurl') || (probe.includes('http') && probe.includes('track'))) return 'trackingUrl';
    if (probe.includes('amount') || probe.includes('cod') || probe.includes('kwd') || probe.includes('price')) return 'amount';
    if (probe.includes('track') || probe.includes('awb') || probe.includes('shipment') || probe.includes('parcel')) return 'tracking';
    if (probe.includes('customer') || probe.includes('name') || probe.includes('contact') || probe.includes('receiver')) return 'contact';
    if (probe.includes('dest') || probe.includes('city') || probe.includes('area') || probe.includes('address')) return 'destination';
    if (probe.includes('date')) return 'date';
    if (field?.defaultValue === 'contact') return 'contact';
    if (field?.defaultValue === 'tracking') return 'tracking';
    if (field?.defaultValue === 'destination') return 'destination';
    return fallbackIndex === 1 ? 'contact' : 'text';
}

function normalizeTemplate(raw, isRTL) {
    if (!raw) return null;
    const bodyText = raw.bodyText || (isRTL ? raw.bodyAr : raw.bodyEn) || raw.bodyEn || '';
    const headerText = raw.headerText || '';
    const footerText = raw.footerText || '';

    const normalizeList = (list, section) => (Array.isArray(list) ? list : []).map((f, idx) => ({
        index: Number(f?.index) || idx + 1,
        buttonIndex: f?.buttonIndex ?? idx,
        subType: f?.subType || (section === 'button' ? 'url' : undefined),
        text: f?.text || '',
        url: f?.url || '',
        key: f?.key || `${section}_${Number(f?.index) || idx + 1}`,
        label: f?.label || (isRTL ? f?.labelAr : f?.labelEn) || f?.labelEn || `Variable ${Number(f?.index) || idx + 1}`,
        placeholder: f?.placeholder || `{{${Number(f?.index) || idx + 1}}}`,
        hint: inferFieldHint(f, Number(f?.index) || idx + 1)
    }));

    const headerFields = normalizeList(raw.headerFields, 'header');
    const bodyFields = normalizeList(raw.bodyFields || raw.fields, 'body');
    const buttonFields = normalizeList(raw.buttonFields, 'button');

    return {
        name: raw.name,
        title: raw.title || (isRTL ? raw.titleAr : raw.titleEn) || raw.name,
        language: raw.language || (isRTL ? 'ar' : 'en_US'),
        category: raw.category || 'UTILITY',
        status: raw.status || 'APPROVED',
        headerText,
        bodyText,
        footerText,
        headerFields,
        bodyFields,
        buttonFields,
        components: Array.isArray(raw.components) ? raw.components : []
    };
}

function replacePlaceholders(text, fields, valuesByKey) {
    if (!text) return '';
    return String(text).replace(/\{\{(\d+)\}\}/g, (_, numStr) => {
        const idx = Number(numStr);
        const field = fields.find((f) => Number(f.index) === idx) || fields[idx - 1];
        const val = field ? valuesByKey[field.key] : '';
        return String(val || '').trim() ? val : `[${field?.label || `var ${idx}`}]`;
    });
}

function formatKuwaitDate() {
    try {
        return new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Kuwait',
            year: 'numeric',
            month: 'short',
            day: '2-digit'
        }).format(new Date());
    } catch {
        return new Date().toISOString().slice(0, 10);
    }
}

export const ReplyComposer = ({
    conversation,
    shipment,
    draftText,
    onDraftChange
}) => {
    const { isRTL } = useLanguage();
    const auth = useAuth() || {};
    const { user } = auth;
    const {
        windowStatus = { inside24hWindow: true },
        pendingDraftConversation,
        activePartyRole,
        sendMessage,
        sendingMessage = false,
        templates: contextTemplates,
        templatesSource,
        loadingTemplates = false,
        loadTemplates,
        logisticsContext
    } = useSupportChat();

    const [composerMode, setComposerMode] = useState('free');
    const [freeText, setFreeText] = useState(draftText || '');
    const [isPrivate, setIsPrivate] = useState(false);
    const [selectedTemplateName, setSelectedTemplateName] = useState('customer_inquiry_start');
    const [templateValues, setTemplateValues] = useState({});
    const [isTemplateDrawerOpen, setIsTemplateDrawerOpen] = useState(false);
    const [quietHoursBypass, setQuietHoursBypass] = useState(false);
    const [operatorReason, setOperatorReason] = useState('');
    const [quietHoursRequiredByServer, setQuietHoursRequiredByServer] = useState(false);
    const [sendError, setSendError] = useState(null);
    const [sendNotice, setSendNotice] = useState(null);

    useEffect(() => {
        if (typeof draftText === 'string') {
            setFreeText(draftText);
        }
    }, [draftText]);

    // Sync live templates on mount if not already loaded
    useEffect(() => {
        if (typeof loadTemplates === 'function' && (!Array.isArray(contextTemplates) || contextTemplates.length === 0)) {
            loadTemplates(false);
        }
    }, [loadTemplates, contextTemplates]);

    const activeConv = conversation;
    const activeShipment = logisticsContext?.activeShipments?.[0] || shipment || activeConv?.activeShipment || {};
    const trackingNumber = activeShipment?.trackingNumber || '';
    const customerName = logisticsContext?.customer?.name || activeConv?.contact?.name || 'Customer';
    const customerPhone = logisticsContext?.customer?.phone || activeConv?.contact?.phone || '';
    const isDraftConversation = Boolean(activeConv?.isDraft || (!activeConv?.id && pendingDraftConversation));
    const composerResetKey = `${activeConv?.id ?? 'draft'}:${activeConv?.partyRole || activePartyRole || ''}`;
    const prevResetKeyRef = React.useRef(composerResetKey);

    // Channel capabilities (default to WhatsApp capabilities when omitted by legacy callers/tests)
    const capabilities = activeConv?.channelCapabilities || {
        has24hWindow: true,
        supportsMetaTemplates: true,
        isReadOnly: Boolean(activeConv?.isReadOnly)
    };
    const isReadOnlyChannel = Boolean(activeConv?.isReadOnly || capabilities.isReadOnly);
    const has24hWindow = capabilities.has24hWindow !== false;
    const supportsMetaTemplates = capabilities.supportsMetaTemplates !== false && !isReadOnlyChannel;
    const canSendFreeText = !isDraftConversation && !isReadOnlyChannel && (!has24hWindow || windowStatus.inside24hWindow);

    // The API exposes configuration state, never the personal token itself.
    const hasChatwootToken = user?.hasChatwootToken === true;
    const canBypassQuietHours = useMemo(() => canUserBypassQuietHours(auth, 'SUPPORT'), [auth]);
    const isQuietHoursNow = useMemo(() => isKuwaitQuietHoursNow(), []);

    const availableTemplates = useMemo(() => {
        const rawList = Array.isArray(contextTemplates) && contextTemplates.length > 0
            ? contextTemplates
            : FALLBACK_APPROVED_TEMPLATES;
        return rawList
            .filter((t) => t?.name && t.name !== 'otptargetlogin')
            .map((t) => normalizeTemplate(t, isRTL))
            .filter(Boolean);
    }, [contextTemplates, isRTL]);

    // Ensure selectedTemplateName remains valid when live templates arrive
    useEffect(() => {
        if (availableTemplates.length === 0) return;
        if (!availableTemplates.some((t) => t.name === selectedTemplateName)) {
            const preferred = availableTemplates.find((t) => t.name === 'customer_inquiry_start') || availableTemplates[0];
            if (preferred) setSelectedTemplateName(preferred.name);
        }
    }, [availableTemplates, selectedTemplateName]);

    // Reset composer state when switching conversations or party role
    useEffect(() => {
        if (prevResetKeyRef.current !== composerResetKey) {
            prevResetKeyRef.current = composerResetKey;
            setFreeText(draftText || '');
            setTemplateValues({});
        }
        setSendError(null);
        setSendNotice(null);
        setQuietHoursRequiredByServer(false);
        setQuietHoursBypass(false);
        setOperatorReason('');
        setIsTemplateDrawerOpen(false);
        if (isReadOnlyChannel) {
            setIsPrivate(true);
            setComposerMode('free');
        } else if (isDraftConversation) {
            setComposerMode(supportsMetaTemplates ? 'template' : 'free');
        } else if (!supportsMetaTemplates) {
            setComposerMode('free');
        }
    }, [composerResetKey, draftText, isDraftConversation, isReadOnlyChannel, supportsMetaTemplates]);

    // Public replies require templates after expiry or on lazy draft threads; private notes remain available.
    useEffect(() => {
        if (isReadOnlyChannel) {
            setIsPrivate(true);
            setComposerMode('free');
            return;
        }
        if ((isDraftConversation || (has24hWindow && !windowStatus.inside24hWindow)) && !isPrivate) {
            setComposerMode(supportsMetaTemplates ? 'template' : 'free');
        }
    }, [has24hWindow, supportsMetaTemplates, isReadOnlyChannel, isDraftConversation, windowStatus.inside24hWindow, isPrivate]);

    const currentTemplate = useMemo(
        () => availableTemplates.find((t) => t.name === selectedTemplateName) || availableTemplates[0] || normalizeTemplate(FALLBACK_APPROVED_TEMPLATES[0], isRTL),
        [availableTemplates, selectedTemplateName, isRTL]
    );

    const resolveFieldDefault = (field, tmpl) => {
        const hint = field.hint;
        if (hint === 'contact') return customerName;
        if (hint === 'tracking') return trackingNumber;
        if (hint === 'destination') return formatDestination(activeShipment?.destination);
        if (hint === 'date') return formatKuwaitDate();
        if (hint === 'amount') {
            const rawAmount = activeShipment?.codAmount ?? activeShipment?.remainingBalance;
            if (rawAmount === null || rawAmount === undefined || rawAmount === '') return '';
            const formatted = Number(rawAmount).toFixed(3);
            const hasKwdSuffix = /\bkwd\b/i.test(tmpl?.bodyText || '');
            return hasKwdSuffix ? formatted : `${formatted} KWD`;
        }
        if (hint === 'paymentUrl') {
            if (!trackingNumber) return '';
            if (field.url && field.url.includes('{{') && !field.url.startsWith('{{')) {
                return trackingNumber;
            }
            return `https://target-kw.com/pay/${encodeURIComponent(trackingNumber)}`;
        }
        if (hint === 'locationUrl') {
            if (!trackingNumber) return '';
            if (field.url && field.url.includes('{{') && !field.url.startsWith('{{')) {
                return trackingNumber;
            }
            return `https://target-kw.com/track/${encodeURIComponent(trackingNumber)}/location`;
        }
        if (hint === 'trackingUrl') {
            if (!trackingNumber) return '';
            if (field.url && field.url.includes('{{') && !field.url.startsWith('{{')) {
                return trackingNumber;
            }
            return `https://target-kw.com/track/${encodeURIComponent(trackingNumber)}`;
        }
        return '';
    };

    const convKeyPrefix = activeConv?.id ? `${activeConv.id}:` : '';

    const getFieldValue = (section, field) => {
        const stateKey = `${convKeyPrefix}${currentTemplate.name}:${section}:${field.key}`;
        if (Object.prototype.hasOwnProperty.call(templateValues, stateKey)) {
            return templateValues[stateKey];
        }
        return resolveFieldDefault(field, currentTemplate);
    };

    const setFieldValue = (section, field, value) => {
        const stateKey = `${convKeyPrefix}${currentTemplate.name}:${section}:${field.key}`;
        setTemplateValues((prev) => ({ ...prev, [stateKey]: value }));
    };

    const headerMap = useMemo(() => {
        const map = {};
        currentTemplate.headerFields.forEach((f) => {
            map[f.key] = getFieldValue('header', f);
        });
        return map;
    }, [currentTemplate, templateValues, convKeyPrefix, customerName, trackingNumber, activeShipment?.destination]);

    const bodyMap = useMemo(() => {
        const map = {};
        currentTemplate.bodyFields.forEach((f) => {
            map[f.key] = getFieldValue('body', f);
        });
        return map;
    }, [currentTemplate, templateValues, convKeyPrefix, customerName, trackingNumber, activeShipment?.destination, activeShipment?.codAmount, activeShipment?.remainingBalance]);

    const buttonMap = useMemo(() => {
        const map = {};
        currentTemplate.buttonFields.forEach((f) => {
            map[f.key] = getFieldValue('button', f);
        });
        return map;
    }, [currentTemplate, templateValues, convKeyPrefix, trackingNumber]);

    if (!activeConv) return null;

    const allFields = [
        ...currentTemplate.headerFields.map((f) => ({ section: 'header', field: f, value: headerMap[f.key] })),
        ...currentTemplate.bodyFields.map((f) => ({ section: 'body', field: f, value: bodyMap[f.key] })),
        ...currentTemplate.buttonFields.map((f) => ({ section: 'button', field: f, value: buttonMap[f.key] }))
    ];

    const filledCount = allFields.filter((entry) => String(entry.value || '').trim().length > 0).length;
    const totalFields = allFields.length;
    const templateValuesComplete = totalFields === 0 || filledCount === totalFields;
    const missingQuietHoursReason = quietHoursBypass && canBypassQuietHours && !operatorReason.trim();
    const showQuietHoursControls = canBypassQuietHours && (isQuietHoursNow || quietHoursRequiredByServer);

    const previewHeader = replacePlaceholders(currentTemplate.headerText, currentTemplate.headerFields, headerMap);
    const previewBody = replacePlaceholders(currentTemplate.bodyText, currentTemplate.bodyFields, bodyMap);
    const previewButtons = currentTemplate.buttonFields.map((bf) => ({
        key: bf.key,
        text: bf.text || bf.label,
        url: bf.url
            ? String(bf.url).replace(/\{\{(\d+)\}\}/g, () => buttonMap[bf.key] || `[${bf.label}]`)
            : buttonMap[bf.key]
    }));

    const handleTemplateSelect = (nextName) => {
        setSelectedTemplateName(nextName);
        setSendError(null);
        setSendNotice(null);
        setIsTemplateDrawerOpen(true);
    };

    const handleSend = async (e) => {
        e?.preventDefault();
        setSendError(null);
        setSendNotice(null);

        if (!hasChatwootToken) {
            setSendError(isRTL
                ? 'يلزم وجود رمز Inbox شخصي لحسابك لإرسال الردود. يرجى التواصل مع مسؤول النظام.'
                : 'Inbox Personal Access Token Required: Please ask an admin to configure your credentials in User Management to send replies.'
            );
            return;
        }

        const isTemplateMode = !isPrivate && supportsMetaTemplates && (composerMode === 'template' || isDraftConversation || (has24hWindow && !windowStatus.inside24hWindow));
        if (isTemplateMode && missingQuietHoursReason) {
            setSendError(isRTL
                ? 'يرجى إدخال سبب الاستثناء لإرسال القالب خلال ساعات الهدوء.'
                : 'Operator reason is required to override Kuwait quiet hours.'
            );
            setIsTemplateDrawerOpen(true);
            return;
        }

        try {
            if (isTemplateMode) {
                const headerParams = currentTemplate.headerFields.map((f) => String(headerMap[f.key] || '').trim());
                const bodyParams = currentTemplate.bodyFields.map((f) => String(bodyMap[f.key] || '').trim());
                const buttonParams = currentTemplate.buttonFields.map((f) => String(buttonMap[f.key] || '').trim());
                const renderedContent = [previewHeader, previewBody, currentTemplate.footerText]
                    .filter(Boolean)
                    .join('\n');

                const payload = {
                    content: renderedContent,
                    isTemplate: true,
                    templateName: currentTemplate.name,
                    templateParams: {
                        header: headerParams,
                        body: bodyParams,
                        buttons: buttonParams
                    },
                    headerParams,
                    buttonParams,
                    language: currentTemplate.language || 'en_US',
                    recipientPhone: customerPhone || undefined,
                    recipientName: customerName || undefined,
                    trackingNumber: trackingNumber || undefined
                };

                if (quietHoursBypass && canBypassQuietHours) {
                    payload.quietHoursExceptionRequested = true;
                    payload.operatorReason = operatorReason.trim();
                    payload.confirmed = true;
                }

                const res = await sendMessage(payload);
                if (res?.queued || res?.dispatchStatus === 'QUEUED') {
                    setSendNotice(res?.message || (isRTL
                        ? 'تمت جدولة القالب للإرسال بعد انتهاء ساعات الهدوء في الكويت.'
                        : 'Template queued for delivery after Kuwait quiet hours.'));
                } else {
                    setIsTemplateDrawerOpen(false);
                }
            } else {
                if (!freeText.trim()) return;
                await sendMessage({
                    content: freeText.trim(),
                    isTemplate: false,
                    isPrivate
                });
                setFreeText('');
                onDraftChange?.('');
            }
        } catch (err) {
            console.error('[ReplyComposer] send error:', err);
            const data = err?.response?.data || {};
            const code = data.code || '';
            const primaryError = data.error || err?.message || 'Failed to send message';
            const detailReason = data.reason && data.reason !== primaryError ? data.reason : '';
            const combinedMessage = detailReason ? `${primaryError} — ${detailReason}` : primaryError;
            setSendError(combinedMessage);

            if (
                code === 'QUIET_HOURS_SUPPRESSED' ||
                code === 'DEFER_QUIET_HOURS' ||
                /quiet.?hours/i.test(combinedMessage)
            ) {
                setQuietHoursRequiredByServer(true);
                setIsTemplateDrawerOpen(true);
            }
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };
    return (
        <div
            data-testid="reply-composer-pane"
            className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 space-y-2 shrink-0"
        >
            {/* Missing Agent Token RBAC Guard Alert */}
            {!hasChatwootToken && (
                <div
                    data-testid="no-token-warning"
                    className="px-2.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 flex items-center gap-2 text-xs font-semibold"
                >
                    <span className="material-symbols-outlined text-base shrink-0">lock</span>
                    <span className="flex-1">
                        {isRTL
                            ? 'يلزم وجود رمز دخول شخصي (Inbox Access Token) لحسابك لإرسال الردود. يرجى التواصل مع مسؤول النظام لتفعيله في إدارة المستخدمين.'
                            : 'Personal Inbox token required to reply: Please contact an administrator to configure your Inbox credentials in User Management to send replies.'}
                    </span>
                </div>
            )}

            {/* Error banner if send failed */}
            {sendError && (
                <div
                    data-testid="composer-send-error"
                    className="px-2.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs flex items-start justify-between gap-2 font-semibold"
                >
                    <div className="flex items-start gap-1.5 min-w-0">
                        <span className="material-symbols-outlined text-sm shrink-0 mt-0.5">error</span>
                        <span className="break-words">{sendError}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setSendError(null)}
                        className="inline-flex items-center justify-center h-5 w-5 rounded-full hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors shrink-0"
                        aria-label="Dismiss error"
                    >
                        <span className="material-symbols-outlined text-xs">close</span>
                    </button>
                </div>
            )}

            {/* Queued / Notice banner */}
            {sendNotice && (
                <div
                    data-testid="composer-queued-notice"
                    className="px-2.5 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200 text-xs flex items-center justify-between gap-2 font-semibold"
                >
                    <div className="flex items-center gap-1.5 min-w-0">
                        <span className="material-symbols-outlined text-sm shrink-0">schedule</span>
                        <span>{sendNotice}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => setSendNotice(null)}
                        className="inline-flex items-center justify-center h-5 w-5 rounded-full hover:bg-amber-100 dark:hover:bg-amber-900/50 shrink-0"
                    >
                        <span className="material-symbols-outlined text-xs">close</span>
                    </button>
                </div>
            )}

            {/* Compact Mode Switcher + 24h Window Indicator + Private Note Toggle */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <div className="inline-flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200/80 dark:border-slate-700 text-xs font-bold">
                        <button
                            type="button"
                            data-testid="composer-mode-free"
                            disabled={!windowStatus.inside24hWindow}
                            onClick={() => { setIsPrivate(false); setComposerMode('free'); }}
                            aria-pressed={composerMode === 'free' && !isPrivate}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors disabled:opacity-40 ${
                                composerMode === 'free' && !isPrivate
                                    ? 'bg-primary text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                        >
                            <span className="material-symbols-outlined text-xs">edit_note</span>
                            <span>{isRTL ? 'رد حر' : 'Free Text'}</span>
                        </button>
                        <button
                            type="button"
                            data-testid="composer-mode-template"
                            onClick={() => { setIsPrivate(false); setComposerMode('template'); }}
                            aria-pressed={(composerMode === 'template' || !windowStatus.inside24hWindow) && !isPrivate}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                                (composerMode === 'template' || !windowStatus.inside24hWindow) && !isPrivate
                                    ? 'bg-primary text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                        >
                            <span className="material-symbols-outlined text-xs">verified</span>
                            <span>{isRTL ? 'قالب ميتا' : 'Meta Template'}</span>
                        </button>
                    </div>

                    {!windowStatus.inside24hWindow && !isPrivate && (
                        <span
                            data-testid="window-expired-composer-banner"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 text-[10px] font-bold"
                        >
                            <span className="material-symbols-outlined text-xs">schedule</span>
                            <span>{isRTL ? 'انتهت نافذة الـ 24 ساعة — قوالب معتمدة فقط' : '24h window expired · Templates only'}</span>
                        </span>
                    )}
                </div>

                <label className="cursor-pointer inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 select-none shrink-0">
                    <input
                        type="checkbox"
                        data-testid="private-note-toggle"
                        checked={isPrivate}
                        onChange={(e) => {
                            setIsPrivate(e.target.checked);
                            if (e.target.checked) setComposerMode('free');
                        }}
                        className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600 accent-amber-500 cursor-pointer"
                    />
                    <span className="text-[11px] font-semibold flex items-center gap-1">
                        <span className="material-symbols-outlined text-xs text-amber-500">lock</span>
                        <span>{isRTL ? 'ملاحظة خاصة' : 'Internal Note'}</span>
                    </span>
                </label>
            </div>

            {/* Mode A: Free Text or Internal Note */}
            {isPrivate || (composerMode === 'free' && windowStatus.inside24hWindow) ? (
                <form onSubmit={handleSend} className="space-y-1.5">
                    <textarea
                        data-testid="free-text-input"
                        value={freeText}
                        onChange={(e) => {
                            setFreeText(e.target.value);
                            onDraftChange?.(e.target.value);
                        }}
                        onKeyDown={handleKeyDown}
                        disabled={!hasChatwootToken || sendingMessage}
                        rows={2}
                        placeholder={
                            !hasChatwootToken
                                ? (isRTL ? 'يتطلب إدخال رمز Inbox في إدارة المستخدمين...' : 'Personal Inbox token required to reply...')
                                : (isPrivate
                                    ? (isRTL ? 'اكتب ملاحظة داخلية خاصة بفريق العمل...' : 'Write an internal note for staff...')
                                    : (isRTL ? 'اكتب رداً حراً للعميل (اضغط Enter للإرسال)...' : 'Type a reply to customer (Enter to send)...'))
                        }
                        className={`w-full px-3 py-2 text-xs rounded-xl border focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none leading-relaxed transition-colors disabled:opacity-50 ${
                            isPrivate
                                ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-300 dark:border-amber-700/70 text-amber-950 dark:text-amber-100 placeholder:text-amber-700/50 dark:placeholder:text-amber-300/50 focus:border-amber-500'
                                : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-primary'
                        }`}
                    />
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono truncate">
                            {user?.name ? `${isRTL ? 'المرسل' : 'Agent'}: ${user.name}` : ''}
                        </span>
                        <button
                            type="submit"
                            data-testid="send-free-text-btn"
                            disabled={!hasChatwootToken || sendingMessage || !freeText.trim()}
                            className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                                isPrivate
                                    ? 'bg-amber-500 hover:bg-amber-600 text-white'
                                    : 'bg-primary hover:bg-primary/90 text-white'
                            }`}
                        >
                            {sendingMessage ? (
                                <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                            ) : (
                                <>
                                    <span className="material-symbols-outlined text-sm">send</span>
                                    <span>{isPrivate ? (isRTL ? 'حفظ الملاحظة' : 'Save Note') : (isRTL ? 'إرسال' : 'Send')}</span>
                                </>
                            )}
                        </button>
                    </div>
                </form>
            ) : (
                /* Mode B: Compact & Collapsible Live Meta Template Dispatcher */
                <form onSubmit={handleSend} className="space-y-2">
                    {/* Slim Top Control Bar: Template Selector + Refresh + Expand/Collapse + Send */}
                    <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
                        <select
                            data-testid="template-selector"
                            aria-label={isRTL ? 'اختر قالب ميتا المعتمد' : 'Select Approved Meta Template'}
                            value={currentTemplate.name}
                            onChange={(e) => handleTemplateSelect(e.target.value)}
                            disabled={!hasChatwootToken || sendingMessage}
                            className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white font-semibold focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary disabled:opacity-50"
                        >
                            {availableTemplates.map((t) => (
                                <option key={`${t.name}:${t.language}`} value={t.name}>
                                    {t.title && t.title !== t.name ? `${t.title} (${t.name})` : t.name} · {t.language}
                                </option>
                            ))}
                        </select>

                        <button
                            type="button"
                            data-testid="refresh-templates-btn"
                            onClick={() => loadTemplates?.(true)}
                            disabled={loadingTemplates}
                            title={isRTL ? 'تحديث قوالب ميتا' : 'Sync live Meta templates'}
                            aria-label={isRTL ? 'تحديث قوالب ميتا' : 'Sync live Meta templates'}
                            className="inline-flex items-center justify-center h-8 w-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 shrink-0 cursor-pointer"
                        >
                            <span className={`material-symbols-outlined text-sm ${loadingTemplates ? 'animate-spin' : ''}`}>refresh</span>
                        </button>

                        <button
                            type="button"
                            data-testid="template-drawer-toggle"
                            aria-expanded={isTemplateDrawerOpen}
                            onClick={() => setIsTemplateDrawerOpen((open) => !open)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-[11px] font-bold transition-colors shrink-0 cursor-pointer ${
                                !templateValuesComplete || showQuietHoursControls
                                    ? 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                            }`}
                        >
                            <span className="material-symbols-outlined text-xs">tune</span>
                            <span>{isRTL ? 'الحقول والمعاينة' : 'Fields & Preview'}</span>
                            <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-white/80 dark:bg-slate-900/70">
                                {filledCount}/{totalFields}
                            </span>
                            <span className="material-symbols-outlined text-xs">
                                {isTemplateDrawerOpen ? 'expand_more' : 'expand_less'}
                            </span>
                        </button>

                        <button
                            type="submit"
                            data-testid="send-template-btn"
                            disabled={!hasChatwootToken || sendingMessage || !templateValuesComplete || missingQuietHoursReason}
                            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                        >
                            {sendingMessage ? (
                                <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                            ) : (
                                <>
                                    <span className="material-symbols-outlined text-sm">send</span>
                                    <span>{isRTL ? 'إرسال القالب' : 'Send Template'}</span>
                                </>
                            )}
                        </button>
                    </div>

                    {/* Collapsed Single-Line Preview Summary (keeps thread spacious on 1280x768) */}
                    {!isTemplateDrawerOpen && (
                        <div
                            data-testid="template-collapsed-preview"
                            onClick={() => setIsTemplateDrawerOpen(true)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setIsTemplateDrawerOpen(true); }}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer hover:border-primary/40 transition-colors"
                        >
                            <span className="truncate">{previewBody}</span>
                            <span className="font-mono text-[10px] text-primary shrink-0">
                                {currentTemplate.language}
                            </span>
                        </div>
                    )}

                    {/* Collapsible Scroll-Capped Template Fields, Live Preview & Quiet-Hours Drawer */}
                    {isTemplateDrawerOpen && (
                        <div
                            data-testid="template-drawer-panel"
                            className="max-h-[32vh] overflow-y-auto pr-0.5 space-y-2 pt-1 border-t border-slate-100 dark:border-slate-800"
                        >
                            {/* Dynamic Template Variable Inputs */}
                            {allFields.length > 0 && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" data-testid="template-value-inputs">
                                    {allFields.map(({ section, field, value }) => (
                                        <label key={`${section}:${field.key}`} className="space-y-0.5 min-w-0">
                                            <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300 flex items-center justify-between gap-1">
                                                <span className="truncate">{field.label}</span>
                                                <span className="font-mono text-[9px] text-slate-400 uppercase">{section} {field.placeholder}</span>
                                            </span>
                                            <input
                                                type="text"
                                                data-testid={`template-value-${field.key}`}
                                                value={value}
                                                onChange={(event) => setFieldValue(section, field, event.target.value)}
                                                disabled={!hasChatwootToken || sendingMessage}
                                                placeholder={field.label}
                                                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary disabled:opacity-50"
                                            />
                                        </label>
                                    ))}
                                </div>
                            )}

                            {/* Kuwait Quiet-Hours Bypass Controls (when in quiet hours or prompted by server) */}
                            {showQuietHoursControls && (
                                <div
                                    data-testid="quiet-hours-bypass-section"
                                    className="p-2.5 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-700/70 space-y-2"
                                >
                                    <label className="flex items-start gap-2 cursor-pointer text-xs">
                                        <input
                                            type="checkbox"
                                            data-testid="quiet-hours-bypass-checkbox"
                                            checked={quietHoursBypass}
                                            onChange={(e) => setQuietHoursBypass(e.target.checked)}
                                            className="mt-0.5 h-3.5 w-3.5 rounded border-amber-400 accent-amber-600 cursor-pointer"
                                        />
                                        <span className="font-bold text-amber-900 dark:text-amber-200 text-[11px] leading-snug">
                                            {isRTL
                                                ? `تجاوز ساعات الهدوء في الكويت (${KUWAIT_QUIET_HOURS_WINDOW}) وإرسال القالب الآن`
                                                : `Override Kuwait quiet hours (${KUWAIT_QUIET_HOURS_WINDOW}) and send immediately`}
                                        </span>
                                    </label>
                                    {quietHoursBypass && (
                                        <input
                                            type="text"
                                            data-testid="quiet-hours-operator-reason"
                                            value={operatorReason}
                                            onChange={(e) => setOperatorReason(e.target.value)}
                                            placeholder={isRTL ? 'سبب استثناء ساعات الهدوء (مطلوب)...' : 'Operator reason for quiet-hours override (required)...'}
                                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                                        />
                                    )}
                                </div>
                            )}

                            {/* Live Exact Meta Preview */}
                            <div
                                className="p-2.5 rounded-xl bg-primary/5 dark:bg-primary/10 border border-primary/20 space-y-1"
                                data-testid="template-preview"
                            >
                                <div className="flex items-center justify-between gap-2 text-[10px]">
                                    <span className="uppercase tracking-wide text-primary font-bold">
                                        {isRTL ? 'معاينة القالب المباشرة' : 'Live Meta Preview'}
                                    </span>
                                    <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                        <span>{currentTemplate.language}</span>
                                        <span>·</span>
                                        <span>{currentTemplate.category}</span>
                                        {templatesSource && (
                                            <>
                                                <span>·</span>
                                                <span className={templatesSource === 'chatwoot' ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-amber-600 dark:text-amber-400'}>
                                                    {templatesSource === 'chatwoot' ? 'LIVE' : 'FALLBACK'}
                                                </span>
                                            </>
                                        )}
                                    </div>
                                </div>
                                {previewHeader && (
                                    <p className="text-xs font-extrabold text-slate-900 dark:text-white">{previewHeader}</p>
                                )}
                                <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed font-medium whitespace-pre-wrap">
                                    {previewBody}
                                </p>
                                {currentTemplate.footerText && (
                                    <p className="text-[10px] text-slate-500 dark:text-slate-400">{currentTemplate.footerText}</p>
                                )}
                                {previewButtons.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 pt-1">
                                        {previewButtons.map((btn) => (
                                            <span
                                                key={btn.key}
                                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-primary/30 bg-white dark:bg-slate-900 text-primary text-[10px] font-bold"
                                            >
                                                <span className="material-symbols-outlined text-xs">open_in_new</span>
                                                <span>{btn.text}</span>
                                                {btn.url && <span className="font-mono opacity-70 truncate max-w-[200px]">{btn.url}</span>}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </form>
            )}
        </div>
    );
};

ReplyComposer.propTypes = {
    conversation: PropTypes.object,
    shipment: PropTypes.object,
    draftText: PropTypes.string,
    onDraftChange: PropTypes.func
};

export default ReplyComposer;
