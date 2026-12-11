import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import StatusBadge from '../components/common/StatusBadge';
import { useLanguage } from '../context/LanguageContext';
import { shipmentService } from '../services/api';
import { PUBLIC_TRACKING_COPY } from './public-tracking/copy';
import PublicTrackingShell from './public-tracking/PublicTrackingShell';
import './public-tracking/publicTracking.css';
import { getApiBaseUrl } from '../utils/env';

const API = getApiBaseUrl();

const DEFAULT_REASONS = [
  'Defective or Damaged',
  'Incorrect Item Received',
  'Size / Fit Issue',
  'Changed Mind / Not as Described',
  'Late Delivery',
];

const RETURN_COPY = {
  en: {
    pageTitle: 'Self-Service Returns | Target Logistics',
    badge: 'Reverse Logistics Portal',
    title: 'Customer Self-Service Returns',
    subtitle:
      'Authorize and schedule reverse courier pickups or hub drop-offs within 14 days of confirmed delivery.',
    trackLink: 'Track a parcel instead',
    step1Title: 'Enter Delivered Tracking Number',
    step1Subtitle: 'Located on your receipt, delivery SMS, or package shipping label.',
    inputLabel: 'Tracking number',
    inputPlaceholder: 'e.g. TRK-KW-DELIVERED-007',
    verifyBtn: 'Verify Return',
    verifyingBtn: 'Checking...',
    alreadyTitle: 'Return Already Authorized',
    alreadySubtitle: 'A reverse waybill has already been created for this consignment.',
    searchAnother: 'Search Another Consignment',
    eligibleLabel: 'Eligible Consignment',
    merchantLabel: 'Merchant:',
    daysRemaining: (days) => `${days} days remaining`,
    reasonLabel: 'Reason for Return *',
    notesLabel: 'Defect Description & Notes (Optional)',
    notesPlaceholder:
      'Provide any additional context or defect details for the merchant inspection team...',
    handoverLabel: 'Return Handover Method *',
    hubTitle: 'Hub Drop-Off',
    hubDesc: 'Drop at any Target Express branch',
    pickupTitle: 'Courier Pickup',
    pickupDesc: 'Driver picks up from your address',
    cancelBtn: 'Cancel',
    submitBtn: 'Authorize & Create Return',
    submittingBtn: 'Generating Label...',
    successTitle: 'Return Waybill Generated!',
    successSubtitle:
      'Please print and attach the return shipping label to your packaged parcel before handover.',
    summaryTracking: 'RETURN TRACKING #',
    summaryDestination: 'MERCHANT DESTINATION',
    summaryMethod: 'HANDOVER METHOD',
    summaryStatus: 'CURRENT STATUS',
    driverCollection: 'Driver Collection',
    hubDropOff: 'Hub Drop-Off',
    printLabelBtn: 'Print Return Label',
    trackReturnBtn: 'Track Return',
    defaults: {
      merchant: 'Target Logistics Client',
      merchantCenter: 'Merchant Receiving Center',
    },
    reasons: {
      'Defective or Damaged': 'Defective or Damaged',
      'Incorrect Item Received': 'Incorrect Item Received',
      'Size / Fit Issue': 'Size / Fit Issue',
      'Changed Mind / Not as Described': 'Changed Mind / Not as Described',
      'Late Delivery': 'Late Delivery',
    },
    errors: {
      notEligible:
        'This shipment is not eligible for return (must be delivered within 14 days).',
      verifyFailed: 'Failed to verify return eligibility.',
      selectReason: 'Please select a reason for the return.',
      createFailed: 'Failed to create return waybill.',
      submitFailed: 'Failed to submit return request.',
    },
  },
  ar: {
    pageTitle: 'بوابة المرتجعات الذاتية | الهدف المتحد التجارية',
    badge: 'بوابة الخدمات اللوجستية العكسية',
    title: 'إرجاع الشحنات بالخدمة الذاتية',
    subtitle:
      'اعتمد طلب الإرجاع وحدد موعد استلام المندوب أو التسليم في المركز خلال 14 يوماً من تأكيد التوصيل.',
    trackLink: 'تتبع شحنة بدلاً من ذلك',
    step1Title: 'أدخل رقم تتبع الشحنة المُسلّمة',
    step1Subtitle: 'موجود على إيصال الاستلام أو رسالة التوصيل النصية أو ملصق الشحنة.',
    inputLabel: 'رقم التتبع',
    inputPlaceholder: 'مثال: TRK-KW-DELIVERED-007',
    verifyBtn: 'التحقق من الأهلية',
    verifyingBtn: 'جاري التحقق...',
    alreadyTitle: 'تم اعتماد طلب الإرجاع مسبقاً',
    alreadySubtitle: 'تم إصدار بوليصة شحن عكسي لهذه الشحنة بالفعل.',
    searchAnother: 'البحث عن شحنة أخرى',
    eligibleLabel: 'شحنة مؤهلة للإرجاع',
    merchantLabel: 'التاجر:',
    daysRemaining: (days) => `متبقي ${days} يوم`,
    reasonLabel: 'سبب الإرجاع *',
    notesLabel: 'وصف العيب والملاحظات (اختياري)',
    notesPlaceholder:
      'أضف أي تفاصيل إضافية أو ملاحظات حول حالة المنتج لفريق الفحص لدى التاجر...',
    handoverLabel: 'طريقة تسليم المرتجع *',
    hubTitle: 'التسليم في المركز',
    hubDesc: 'التسليم في أي فرع لـ Target Express',
    pickupTitle: 'استلام عبر المندوب',
    pickupDesc: 'يقوم المندوب بالاستلام من عنوانك',
    cancelBtn: 'إلغاء',
    submitBtn: 'اعتماد وإنشاء بوليصة الإرجاع',
    submittingBtn: 'جاري إصدار البوليصة...',
    successTitle: 'تم إصدار بوليصة الإرجاع بنجاح!',
    successSubtitle:
      'يرجى طباعة ملصق شحن الإرجاع وإلصاقه على الطرد المغلف قبل التسليم.',
    summaryTracking: 'رقم تتبع المرتجع',
    summaryDestination: 'وجهة التاجر المستلمة',
    summaryMethod: 'طريقة التسليم',
    summaryStatus: 'الحالة الحالية',
    driverCollection: 'استلام عبر المندوب',
    hubDropOff: 'التسليم في المركز',
    printLabelBtn: 'طباعة ملصق الإرجاع',
    trackReturnBtn: 'تتبع المرتجع',
    defaults: {
      merchant: 'عميل تارجت للخدمات اللوجستية',
      merchantCenter: 'مركز استلام التاجر',
    },
    reasons: {
      'Defective or Damaged': 'منتج تالف أو به عيب مصنعي',
      'Incorrect Item Received': 'تم استلام صنف غير صحيح',
      'Size / Fit Issue': 'مشكلة في المقاس أو الملاءمة',
      'Changed Mind / Not as Described': 'تغيير الرأي / غير مطابق للوصف',
      'Late Delivery': 'تأخر في التوصيل',
    },
    errors: {
      notEligible:
        'هذه الشحنة غير مؤهلة للإرجاع (يجب أن يكون قد تم تسليمها خلال 14 يوماً).',
      verifyFailed: 'تعذر التحقق من أهلية الإرجاع.',
      selectReason: 'يرجى اختيار سبب الإرجاع.',
      createFailed: 'تعذر إنشاء بوليصة الإرجاع.',
      submitFailed: 'تعذر إرسال طلب الإرجاع.',
    },
  },
};

export const PublicReturnPortalPage = () => {
  const { trackingNumber: initialTracking } = useParams();
  const navigate = useNavigate();
  const { lang, toggleLanguage } = useLanguage();

  const activeLang = lang === 'ar' ? 'ar' : 'en';
  const copy = RETURN_COPY[activeLang];
  const shellCopy = PUBLIC_TRACKING_COPY[activeLang];

  const [trackingInput, setTrackingInput] = useState(initialTracking || '');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [eligibilityData, setEligibilityData] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  // Form fields
  const [selectedReason, setSelectedReason] = useState('');
  const [notes, setNotes] = useState('');
  const [pickupPreference, setPickupPreference] = useState('DROP_OFF'); // 'DROP_OFF' | 'COURIER_PICKUP'
  const [completedReturn, setCompletedReturn] = useState(null);

  useEffect(() => {
    document.title = copy.pageTitle;
  }, [copy.pageTitle]);

  const checkEligibility = async (tn) => {
    const queryTracking = (tn || trackingInput).trim();
    if (!queryTracking) return;

    try {
      setLoading(true);
      setErrorMsg('');
      setEligibilityData(null);
      setCompletedReturn(null);

      const res = await shipmentService.checkReturnEligibility(queryTracking);
      if (res.success && res.eligible) {
        setEligibilityData(res.data);
        setSelectedReason(res.data.allowedReasons?.[0] || DEFAULT_REASONS[0]);
      } else if (res.alreadyReturned) {
        setEligibilityData({ ...res, isAlreadyReturned: true });
      } else {
        setErrorMsg(res.error || copy.errors.notEligible);
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.error || err.message || copy.errors.verifyFailed);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialTracking) {
      checkEligibility(initialTracking);
    }
  }, [initialTracking]);

  const handleSubmitReturn = async () => {
    if (!selectedReason) {
      setErrorMsg(copy.errors.selectReason);
      return;
    }

    try {
      setSubmitting(true);
      setErrorMsg('');
      const payload = {
        returnReason: selectedReason,
        customerNotes: notes,
        pickupPreference,
      };

      const res = await shipmentService.createPublicReturn(
        eligibilityData.trackingNumber,
        payload
      );
      if (res.success && res.data) {
        setCompletedReturn(res.data);
      } else {
        setErrorMsg(res.error || copy.errors.createFailed);
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.error || err.message || copy.errors.submitFailed);
    } finally {
      setSubmitting(false);
    }
  };

  const resetLookup = () => {
    setEligibilityData(null);
    setCompletedReturn(null);
    setTrackingInput('');
    setErrorMsg('');
  };

  return (
    <PublicTrackingShell lang={activeLang} copy={shellCopy} onToggleLanguage={toggleLanguage}>
      {/* Royal Blue Brand Hero Band */}
      <section
        className="tl-triangle-cluster overflow-hidden text-white"
        style={{ '--tl-cluster-size': '150px' }}
      >
        <div
          className="tl-hero-vignette absolute inset-0 -z-[1] pointer-events-none"
          aria-hidden="true"
        />
        <div className="mx-auto max-w-4xl px-4 pt-12 pb-20 sm:px-6 sm:pt-14 sm:pb-24">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3.5 py-1 text-xs font-bold text-white">
              <svg
                viewBox="0 0 24 24"
                className="w-4 h-4 tl-flip-rtl"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M9 14 4 9l5-5" />
                <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11" />
              </svg>
              <span>{copy.badge}</span>
            </span>

            <Link
              to="/track"
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-white/25 bg-white/10 px-3.5 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white hover:text-[#0019a7]"
            >
              <svg
                viewBox="0 0 24 24"
                className="w-3.5 h-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="6.5" />
                <path d="m16 16 4.5 4.5" />
              </svg>
              <span>{copy.trackLink}</span>
            </Link>
          </div>

          <h1 className="tl-h1 mt-4 font-black text-white">{copy.title}</h1>
          <p className="mt-2.5 max-w-2xl text-sm sm:text-base text-white/85 leading-relaxed">
            {copy.subtitle}
          </p>
        </div>
      </section>

      {/* Main Content Surface */}
      <div className="tl-doodle flex-1">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 -mt-10 pb-16 relative z-10 space-y-6">
          {/* Step 1: Waybill Lookup */}
          {!eligibilityData && !completedReturn && (
            <div className="rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-8 space-y-5">
              <div>
                <h2 className="text-lg font-extrabold text-[#0e1430] tracking-tight">
                  {copy.step1Title}
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-[#6b7194]">{copy.step1Subtitle}</p>
              </div>

              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <label htmlFor="return-tracking-input" className="sr-only">
                    {copy.inputLabel}
                  </label>
                  <svg
                    viewBox="0 0 24 24"
                    className="w-4 h-4 text-[#9aa0bd] pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
                    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
                    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
                    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
                    <path d="M7 8v8M11 8v8M15 8v8M17 8v8" />
                  </svg>
                  <input
                    id="return-tracking-input"
                    type="text"
                    dir={trackingInput ? 'ltr' : activeLang === 'ar' ? 'rtl' : 'ltr'}
                    value={trackingInput}
                    onChange={(e) => setTrackingInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && checkEligibility()}
                    placeholder={copy.inputPlaceholder}
                    className={`w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] ps-10 pe-4 py-3 font-mono text-sm font-semibold text-[#0e1430] placeholder:font-sans placeholder:font-normal placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none ${
                      activeLang === 'ar' && !trackingInput ? 'text-right' : 'text-left'
                    }`}
                  />
                </div>
                <button
                  type="button"
                  disabled={!trackingInput.trim() || loading}
                  onClick={() => checkEligibility()}
                  className="inline-flex items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-[#00136f] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loading ? (
                    <>
                      <span
                        className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
                        aria-hidden="true"
                      />
                      <span>{copy.verifyingBtn}</span>
                    </>
                  ) : (
                    <span>{copy.verifyBtn}</span>
                  )}
                </button>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-[#dc2626]/25 bg-[#fef2f2] px-4 py-3 text-xs sm:text-sm font-semibold text-[#dc2626]"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="w-4 h-4 mt-0.5 shrink-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>
          )}

          {/* State: Already Returned */}
          {eligibilityData?.isAlreadyReturned && (
            <div className="rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-8 text-center space-y-4">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#eef0fa] text-[#0019a7]">
                <svg
                  viewBox="0 0 24 24"
                  className="w-7 h-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </div>
              <div>
                <h2 className="text-xl font-black text-[#0e1430]">{copy.alreadyTitle}</h2>
                <p className="mt-1 text-xs sm:text-sm text-[#6b7194]">{copy.alreadySubtitle}</p>
              </div>
              <div className="tl-ltr inline-block rounded-xl border border-[#e4e7f2] bg-[#f5f6fb] px-4 py-2.5 font-mono text-base font-black text-[#0019a7]">
                {eligibilityData.existingReturnTracking ||
                  eligibilityData.returnTrackingNumber ||
                  'RET-AUTHORIZED'}
              </div>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={resetLookup}
                  className="inline-flex items-center justify-center rounded-[10px] border border-[#e4e7f2] bg-white px-4 py-2 text-xs font-bold text-[#0e1430] transition-colors hover:border-[#0019a7] hover:bg-[#eef0fa] hover:text-[#0019a7]"
                >
                  {copy.searchAnother}
                </button>
              </div>
            </div>
          )}

          {/* Step 2: Return Configuration Form */}
          {eligibilityData && !eligibilityData.isAlreadyReturned && !completedReturn && (
            <div className="rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-8 space-y-6">
              {/* Consignment Banner */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-[#e4e7f2]">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#6b7194]">
                    {copy.eligibleLabel}
                  </span>
                  <div className="tl-ltr mt-0.5 font-mono text-lg font-black text-[#0e1430]">
                    {eligibilityData.trackingNumber}
                  </div>
                  <div className="mt-1 text-xs text-[#6b7194]">
                    {copy.merchantLabel}{' '}
                    <strong className="text-[#0e1430]">
                      {eligibilityData.merchant || copy.defaults.merchant}
                    </strong>{' '}
                    •{' '}
                    <span className="font-bold text-[#059669]">
                      {copy.daysRemaining(eligibilityData.daysRemaining ?? 14)}
                    </span>
                  </div>
                </div>
                <StatusBadge status="delivered" size="sm" />
              </div>

              {/* Return Reason Select */}
              <div className="space-y-1.5">
                <label
                  htmlFor="return-reason-select"
                  className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                >
                  {copy.reasonLabel}
                </label>
                <select
                  id="return-reason-select"
                  value={selectedReason}
                  onChange={(e) => setSelectedReason(e.target.value)}
                  className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 text-sm font-medium text-[#0e1430] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                >
                  {(eligibilityData.allowedReasons || DEFAULT_REASONS).map((reason) => (
                    <option key={reason} value={reason}>
                      {copy.reasons[reason] || reason}
                    </option>
                  ))}
                </select>
              </div>

              {/* Customer Notes */}
              <div className="space-y-1.5">
                <label
                  htmlFor="return-notes-input"
                  className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                >
                  {copy.notesLabel}
                </label>
                <textarea
                  id="return-notes-input"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={copy.notesPlaceholder}
                  rows={3}
                  className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                />
              </div>

              {/* Handover Preference (Hub Drop-off vs Courier Pickup) */}
              <div className="space-y-2">
                <span className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]">
                  {copy.handoverLabel}
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    aria-pressed={pickupPreference === 'DROP_OFF'}
                    onClick={() => setPickupPreference('DROP_OFF')}
                    className={`rounded-xl border-2 p-4 text-start transition-all ${
                      pickupPreference === 'DROP_OFF'
                        ? 'border-[#0019a7] bg-[#eef0fa]/60 tl-shadow-sm'
                        : 'border-[#e4e7f2] bg-white hover:border-[#0019a7]/40'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                          pickupPreference === 'DROP_OFF'
                            ? 'bg-[#0019a7] text-white'
                            : 'bg-[#f5f6fb] text-[#6b7194]'
                        }`}
                      >
                        <svg
                          viewBox="0 0 24 24"
                          className="w-5 h-5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M3 9l1.5-5h15L21 9" />
                          <path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" />
                          <path d="M5 12v8h14v-8" />
                        </svg>
                      </div>
                      <div>
                        <div className="text-sm font-extrabold text-[#0e1430]">
                          {copy.hubTitle}
                        </div>
                        <div className="text-xs text-[#6b7194]">{copy.hubDesc}</div>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-pressed={pickupPreference === 'COURIER_PICKUP'}
                    onClick={() => setPickupPreference('COURIER_PICKUP')}
                    className={`rounded-xl border-2 p-4 text-start transition-all ${
                      pickupPreference === 'COURIER_PICKUP'
                        ? 'border-[#0019a7] bg-[#eef0fa]/60 tl-shadow-sm'
                        : 'border-[#e4e7f2] bg-white hover:border-[#0019a7]/40'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                          pickupPreference === 'COURIER_PICKUP'
                            ? 'bg-[#0019a7] text-white'
                            : 'bg-[#f5f6fb] text-[#6b7194]'
                        }`}
                      >
                        <svg
                          viewBox="0 0 24 24"
                          className="w-5 h-5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M1 3h15v13H1z" />
                          <path d="M16 8h4l3 3v5h-7V8z" />
                          <circle cx="5.5" cy="18.5" r="2.5" />
                          <circle cx="18.5" cy="18.5" r="2.5" />
                        </svg>
                      </div>
                      <div>
                        <div className="text-sm font-extrabold text-[#0e1430]">
                          {copy.pickupTitle}
                        </div>
                        <div className="text-xs text-[#6b7194]">{copy.pickupDesc}</div>
                      </div>
                    </div>
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-[#dc2626]/25 bg-[#fef2f2] px-4 py-3 text-xs sm:text-sm font-semibold text-[#dc2626]"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="w-4 h-4 mt-0.5 shrink-0"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={resetLookup}
                  className="rounded-[10px] border border-[#e4e7f2] bg-white px-4 py-2.5 text-xs font-bold text-[#6b7194] transition-colors hover:bg-[#eef0fa] hover:text-[#0019a7]"
                >
                  {copy.cancelBtn}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmitReturn}
                  className="inline-flex items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-6 py-3 text-sm font-bold text-white tl-shadow-sm transition-colors hover:bg-[#00136f] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting ? (
                    <>
                      <span
                        className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
                        aria-hidden="true"
                      />
                      <span>{copy.submittingBtn}</span>
                    </>
                  ) : (
                    <>
                      <svg
                        viewBox="0 0 24 24"
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                      <span>{copy.submitBtn}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Step 3: Success Return Created */}
          {completedReturn && (
            <div className="rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-8 space-y-6">
              <div className="text-center space-y-2">
                <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#ecfdf5] text-[#059669]">
                  <svg
                    viewBox="0 0 24 24"
                    className="w-8 h-8"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <path d="M22 4 12 14.01l-3-3" />
                  </svg>
                </div>
                <h2 className="text-2xl font-black text-[#0e1430] tracking-tight">
                  {copy.successTitle}
                </h2>
                <p className="mx-auto max-w-md text-xs sm:text-sm text-[#6b7194]">
                  {copy.successSubtitle}
                </p>
              </div>

              {/* Summary Details */}
              <div className="rounded-xl border border-[#e4e7f2] bg-[#f5f6fb] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[#6b7194]">{copy.summaryTracking}</span>
                  <span className="tl-ltr font-mono text-sm font-black text-[#0019a7]">
                    {completedReturn.trackingNumber}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[#6b7194]">{copy.summaryDestination}</span>
                  <span className="font-bold text-[#0e1430]">
                    {completedReturn.destination?.company ||
                      completedReturn.destination?.contactPerson ||
                      copy.defaults.merchantCenter}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[#6b7194]">{copy.summaryMethod}</span>
                  <span className="inline-flex items-center rounded-full bg-[#eef0fa] px-2.5 py-0.5 text-[11px] font-bold text-[#0019a7]">
                    {pickupPreference === 'COURIER_PICKUP'
                      ? copy.driverCollection
                      : copy.hubDropOff}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-[#6b7194]">{copy.summaryStatus}</span>
                  <StatusBadge
                    status={completedReturn.status || 'return_initiated'}
                    size="xs"
                  />
                </div>
              </div>

              {/* Print & Track Actions */}
              <div className="flex flex-col sm:flex-row gap-3 pt-1">
                <a
                  href={`${API}/shipments/${completedReturn.trackingNumber}/label`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-3 text-sm font-bold text-white tl-shadow-sm transition-colors hover:bg-[#00136f]"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="w-4 h-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M6 9V2h12v7" />
                    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                    <rect x="6" y="14" width="12" height="8" />
                  </svg>
                  <span>{copy.printLabelBtn}</span>
                </a>
                <button
                  type="button"
                  onClick={() => navigate(`/track/${completedReturn.trackingNumber}`)}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-[10px] border border-[#e4e7f2] bg-white px-5 py-3 text-sm font-bold text-[#0e1430] transition-colors hover:border-[#0019a7] hover:bg-[#eef0fa] hover:text-[#0019a7]"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="w-4 h-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 3v4" />
                  </svg>
                  <span>{copy.trackReturnBtn}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </PublicTrackingShell>
  );
};

export default PublicReturnPortalPage;
