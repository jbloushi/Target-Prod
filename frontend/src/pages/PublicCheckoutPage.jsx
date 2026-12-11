import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { publicCheckoutService } from '../services/api';
import { PUBLIC_TRACKING_COPY } from './public-tracking/copy';
import PublicTrackingShell from './public-tracking/PublicTrackingShell';
import './public-tracking/publicTracking.css';

const CHECKOUT_COPY = {
  en: {
    pageTitle: 'Pay-by-Link Checkout | Target Logistics',
    pageTitleWithCode: (code) => `Pay ${code} | Target Logistics`,
    gatewayBadge: 'Pay-by-Link Gateway',
    encryptedBadge: '256-Bit Encrypted S2S',
    heroTitle: 'Complete Shipment Payment',
    heroSubtitle:
      'Settle airfreight charges securely via K-Net, Visa / Mastercard, or Apple Pay.',
    loadingText: 'Loading secure checkout gateway...',
    unavailableTitle: 'Checkout Unavailable',
    unavailableFallback: 'Failed to load checkout details. Please check the link.',
    goToTracking: 'Go to Tracking Portal',
    paidTitle: 'Payment Successfully Settled!',
    paidSubtitlePrefix: 'Your settlement for consignment',
    paidSubtitleSuffix: 'has been confirmed.',
    waybillLabel: 'WAYBILL NUMBER',
    amountSettledLabel: 'AMOUNT SETTLED',
    channelLabel: 'PAYMENT CHANNEL',
    referenceLabel: 'REFERENCE CODE',
    defaultChannel: 'K-Net Local Debit',
    defaultRef: 'KNET-TX-SETTLED',
    trackLiveBtn: 'Track Live Consignment',
    invoiceTitle: 'Consignment Invoice',
    waybillRefLabel: 'WAYBILL REFERENCE',
    carrierLabel: 'Carrier:',
    defaultCarrier: 'Target Express',
    defaultOrigin: 'Kuwait',
    defaultDest: 'Destination',
    pcsUnit: 'Pcs',
    kgUnit: 'kg',
    baseFeeLabel: 'Base Airfreight Fee',
    surchargeLabel: 'Fuel Surcharge & Handling',
    totalPayableLabel: 'Total Payable',
    selectChannelTitle: 'Select Payment Channel',
    tabKnet: 'K-Net Debit',
    tabCard: 'Visa / Mastercard',
    tabApplePay: 'Apple Pay',
    bankLabel: 'Select Kuwait Bank *',
    knetCardLabel: 'K-Net Card Number *',
    knetCardPlaceholder: 'Prefix + Card digits',
    expiryLabel: 'Expiry (MM/YY) *',
    pinLabel: 'ATM PIN *',
    pinPlaceholder: '4-digit PIN',
    cardholderLabel: 'Cardholder Name *',
    cardholderPlaceholder: 'Full name as printed on card',
    cardNumberLabel: 'Card Number *',
    cardExpiryShortLabel: 'Expiry *',
    cvvLabel: 'CVV / CVC *',
    applePayTitle: 'Apple Pay Express Settlement',
    applePayDesc:
      'Confirm payment with Touch ID or Face ID directly on your Apple device.',
    processingBtn: 'Processing Gateway Settlement...',
    applePayBtn: (amount, currency) => `Pay ${amount} ${currency}`,
    settleBtn: (amount, currency) => `Settle ${amount} ${currency} Now`,
    cbkNotice:
      'Target Logistics processes transactions through Central Bank of Kuwait licensed gateways.',
    declinedError: 'Payment declined. Please verify your details.',
    failedError: 'Payment processing failed',
    banks: [
      { value: 'NBK', label: 'National Bank of Kuwait (NBK)' },
      { value: 'CBK', label: 'Commercial Bank of Kuwait (CBK)' },
      { value: 'GBK', label: 'Gulf Bank' },
      { value: 'KFH', label: 'Kuwait Finance House (KFH)' },
      { value: 'BOUBYAN', label: 'Boubyan Bank' },
      { value: 'BURGAN', label: 'Burgan Bank' },
      { value: 'WARBA', label: 'Warba Bank' },
    ],
  },
  ar: {
    pageTitle: 'بوابة الدفع الإلكتروني | الهدف المتحد التجارية',
    pageTitleWithCode: (code) => `دفع رسوم ${code} | الهدف المتحد التجارية`,
    gatewayBadge: 'بوابة الدفع بالرابط',
    encryptedBadge: 'تشفير آمن 256-Bit',
    heroTitle: 'إتمام دفع رسوم الشحنة',
    heroSubtitle:
      'قم بتسوية رسوم الشحن الجوي بأمان عبر كي نت (K-Net) أو فيزا / ماستركارد أو Apple Pay.',
    loadingText: 'جاري تحميل بوابة الدفع الآمنة...',
    unavailableTitle: 'بوابة الدفع غير متاحة',
    unavailableFallback: 'تعذر تحميل تفاصيل الدفع. يرجى التحقق من الرابط.',
    goToTracking: 'الانتقال إلى بوابة التتبع',
    paidTitle: 'تمت تسوية الدفع بنجاح!',
    paidSubtitlePrefix: 'تم تأكيد سداد رسوم الشحنة رقم',
    paidSubtitleSuffix: 'بنجاح.',
    waybillLabel: 'رقم البوليصة',
    amountSettledLabel: 'المبلغ المدفوع',
    channelLabel: 'وسيلة الدفع',
    referenceLabel: 'رقم المرجع',
    defaultChannel: 'بطاقة كي نت (K-Net)',
    defaultRef: 'KNET-TX-SETTLED',
    trackLiveBtn: 'تتبع الشحنة مباشرة',
    invoiceTitle: 'فاتورة الشحنة',
    waybillRefLabel: 'مرجع البوليصة',
    carrierLabel: 'الناقل:',
    defaultCarrier: 'تارجت إكسبريس',
    defaultOrigin: 'الكويت',
    defaultDest: 'الوجهة',
    pcsUnit: 'قطعة',
    kgUnit: 'كجم',
    baseFeeLabel: 'رسوم الشحن الجوي الأساسية',
    surchargeLabel: 'رسوم الوقود والمناولة',
    totalPayableLabel: 'إجمالي المبلغ المستحق',
    selectChannelTitle: 'اختر وسيلة الدفع',
    tabKnet: 'كي نت (K-Net)',
    tabCard: 'فيزا / ماستركارد',
    tabApplePay: 'Apple Pay',
    bankLabel: 'اختر البنك الكويتي *',
    knetCardLabel: 'رقم بطاقة كي نت *',
    knetCardPlaceholder: 'البادئة + أرقام البطاقة',
    expiryLabel: 'تاريخ الانتهاء (MM/YY) *',
    pinLabel: 'الرقم السري للبطاقة (PIN) *',
    pinPlaceholder: '4 أرقام',
    cardholderLabel: 'اسم حامل البطاقة *',
    cardholderPlaceholder: 'الاسم الكامل كما هو مطبوع على البطاقة',
    cardNumberLabel: 'رقم البطاقة *',
    cardExpiryShortLabel: 'تاريخ الانتهاء *',
    cvvLabel: 'رمز الأمان (CVV / CVC) *',
    applePayTitle: 'الدفع السريع عبر Apple Pay',
    applePayDesc:
      'أكّد عملية الدفع باستخدام Touch ID أو Face ID مباشرة عبر جهاز Apple الخاص بك.',
    processingBtn: 'جاري معالجة الدفع عبر البوابة...',
    applePayBtn: (amount, currency) => `ادفع ${amount} ${currency}`,
    settleBtn: (amount, currency) => `ادفع ${amount} ${currency} الآن`,
    cbkNotice:
      'تعالج الهدف المتحد التجارية المدفوعات عبر بوابات مرخصة من بنك الكويت المركزي.',
    declinedError: 'تم رفض العملية. يرجى التحقق من بيانات الدفع.',
    failedError: 'تعذرت معالجة عملية الدفع',
    banks: [
      { value: 'NBK', label: 'بنك الكويت الوطني (NBK)' },
      { value: 'CBK', label: 'البنك التجاري الكويتي (CBK)' },
      { value: 'GBK', label: 'بنك الخليج' },
      { value: 'KFH', label: 'بيت التمويل الكويتي (بيتك)' },
      { value: 'BOUBYAN', label: 'بنك بوبيان' },
      { value: 'BURGAN', label: 'بنك برقان' },
      { value: 'WARBA', label: 'بنك وربة' },
    ],
  },
};

export const PublicCheckoutPage = () => {
  const { trackingNumber } = useParams();
  const navigate = useNavigate();
  const { lang, toggleLanguage } = useLanguage();

  const activeLang = lang === 'ar' ? 'ar' : 'en';
  const isRTL = activeLang === 'ar';
  const copy = CHECKOUT_COPY[activeLang];
  const shellCopy = PUBLIC_TRACKING_COPY[activeLang];

  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [paidSuccess, setPaidSuccess] = useState(false);
  const [paymentResult, setPaymentResult] = useState(null);

  // Form State
  const [paymentMethod, setPaymentMethod] = useState('KNET');
  const [knetBank, setKnetBank] = useState('NBK');
  const [cardNumber, setCardNumber] = useState('4111 2222 3333 4444');
  const [cardExpiry, setCardExpiry] = useState('12/28');
  const [cardCvv, setCardCvv] = useState('123');
  const [cardName, setCardName] = useState('');

  useEffect(() => {
    const code = data?.trackingNumber || trackingNumber;
    document.title = code ? copy.pageTitleWithCode(code) : copy.pageTitle;
  }, [copy, data?.trackingNumber, trackingNumber]);

  const fetchCheckout = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await publicCheckoutService.getCheckoutDetails(trackingNumber);
      if (res?.data) {
        setData(res.data);
        if (res.data.destination?.contactPerson) {
          setCardName(res.data.destination.contactPerson);
        } else if (res.data.origin?.contactPerson) {
          setCardName(res.data.origin.contactPerson);
        }
        if (res.data.paid) {
          setPaidSuccess(true);
        }
      }
    } catch (err) {
      console.error(err);
      setError(err.response?.data?.error || copy.unavailableFallback);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!trackingNumber) return;
    fetchCheckout();
  }, [trackingNumber]);

  const handlePay = async (e) => {
    if (e) e.preventDefault();
    try {
      setPaying(true);
      setError('');

      // Attempt live Ottu Payment Gateway session first
      try {
        const sessionRes = await publicCheckoutService.createOttuSession(trackingNumber, {
          customerName:
            cardName ||
            data?.senderName ||
            data?.destination?.contactPerson ||
            data?.origin?.contactPerson,
          customerPhone:
            data?.senderPhone || data?.destination?.phone || data?.origin?.phone,
        });
        if (sessionRes?.alreadyPaid) {
          setPaidSuccess(true);
          return;
        }
        const checkoutUrl = sessionRes?.data?.checkoutUrl;
        const gateway = sessionRes?.data?.gateway;
        if (checkoutUrl && gateway === 'OTTU') {
          window.location.href = checkoutUrl;
          return;
        }
      } catch (ottuErr) {
        console.warn('Ottu session fallback note:', ottuErr?.message);
      }

      const res = await publicCheckoutService.processPayment(trackingNumber, {
        paymentMethod,
        customerName: cardName,
        bank: paymentMethod === 'KNET' ? knetBank : undefined,
      });

      if (res?.success) {
        setPaymentResult(res.data || {});
        setPaidSuccess(true);
      } else {
        setError(res?.error || copy.declinedError);
      }
    } catch (err) {
      console.error(err);
      setError(err.response?.data?.error || err.message || copy.failedError);
    } finally {
      setPaying(false);
    }
  };

  const totalAmount = Number(data?.amount || 0);
  const currency = data?.currency || 'KWD';
  const baseFreight = Number(
    data?.breakdown?.baseFreight ?? totalAmount * 0.85
  ).toFixed(3);
  const hasExplicitSurcharge =
    data?.breakdown?.fuelSurcharge !== undefined ||
    data?.breakdown?.handlingFee !== undefined;
  const surchargeAmount = Number(
    hasExplicitSurcharge
      ? (Number(data?.breakdown?.fuelSurcharge || 0) +
          Number(data?.breakdown?.handlingFee || 0))
      : totalAmount * 0.15
  ).toFixed(3);
  const formattedAmount = totalAmount.toFixed(3);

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
        <div className="mx-auto max-w-5xl px-4 pt-12 pb-20 sm:px-6 sm:pt-14 sm:pb-24">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3.5 py-1 text-xs font-bold text-white">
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
                <rect x="2" y="5" width="20" height="14" rx="2" />
                <line x1="2" y1="10" x2="22" y2="10" />
              </svg>
              <span>{copy.gatewayBadge}</span>
            </span>

            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#059669]/40 bg-[#ecfdf5] px-3 py-1 text-xs font-bold text-[#059669]">
              <svg
                viewBox="0 0 24 24"
                className="w-3.5 h-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              <span>{copy.encryptedBadge}</span>
            </span>
          </div>

          <h1 className="tl-h1 mt-4 font-black text-white">{copy.heroTitle}</h1>
          <p className="mt-2 max-w-2xl text-sm sm:text-base text-white/85 leading-relaxed">
            {copy.heroSubtitle}
          </p>
        </div>
      </section>

      {/* Main Content Surface */}
      <div className="tl-doodle flex-1">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 -mt-10 pb-16 relative z-10">
          {loading && (
            <div
              role="status"
              aria-live="polite"
              className="mx-auto max-w-xl rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-10 sm:p-12 flex flex-col items-center justify-center gap-3 text-center"
            >
              <div
                className="h-10 w-10 rounded-full border-[3px] border-[#eef0fa] border-t-[#0019a7] animate-spin"
                aria-hidden="true"
              />
              <p className="text-sm font-bold text-[#6b7194]">{copy.loadingText}</p>
            </div>
          )}

          {!loading && error && !data && (
            <div
              role="alert"
              className="mx-auto max-w-md rounded-2xl bg-white border border-[#dc2626]/25 tl-shadow-md p-8 text-center space-y-4"
            >
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#fef2f2] text-[#dc2626]">
                <svg
                  viewBox="0 0 24 24"
                  className="w-7 h-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              </div>
              <h2 className="text-xl font-black text-[#0e1430]">{copy.unavailableTitle}</h2>
              <p className="text-xs sm:text-sm text-[#6b7194]">{error}</p>
              <div className="pt-2">
                <Link
                  to="/track"
                  className="inline-flex items-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-2.5 text-xs font-bold text-white transition-colors hover:bg-[#00136f]"
                >
                  <span>{copy.goToTracking}</span>
                  <span aria-hidden="true">{isRTL ? '←' : '→'}</span>
                </Link>
              </div>
            </div>
          )}

          {!loading && (data || paidSuccess) && paidSuccess && (
            <div className="mx-auto max-w-xl rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-8 text-center space-y-6">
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

              <div>
                <h2 className="text-2xl font-black text-[#0e1430] tracking-tight">
                  {copy.paidTitle}
                </h2>
                <p className="mt-1.5 text-xs sm:text-sm text-[#6b7194]">
                  {copy.paidSubtitlePrefix}{' '}
                  <strong className="tl-ltr font-mono text-[#0e1430]">
                    {data?.trackingNumber || trackingNumber}
                  </strong>{' '}
                  {copy.paidSubtitleSuffix}
                </p>
              </div>

              <div className="rounded-xl border border-[#e4e7f2] bg-[#f5f6fb] p-4 space-y-3 text-xs text-start">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#6b7194]">{copy.waybillLabel}</span>
                  <span className="tl-ltr font-mono font-black text-[#0e1430]">
                    {data?.trackingNumber || trackingNumber}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#6b7194]">{copy.amountSettledLabel}</span>
                  <span className="tl-ltr tl-tabular font-mono text-sm font-black text-[#059669]">
                    {Number(data?.amount || data?.totalPaid || 0).toFixed(3)} {currency}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#6b7194]">{copy.channelLabel}</span>
                  <span className="font-bold text-[#0e1430]">
                    {paymentResult?.method || data?.method || copy.defaultChannel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#6b7194]">{copy.referenceLabel}</span>
                  <span className="tl-ltr font-mono text-[#0e1430]">
                    {paymentResult?.reference || copy.defaultRef}
                  </span>
                </div>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/track/${data?.trackingNumber || trackingNumber}`)
                  }
                  className="inline-flex w-full items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-3 text-sm font-bold text-white tl-shadow-sm transition-colors hover:bg-[#00136f]"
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
                  <span>{copy.trackLiveBtn}</span>
                  <span aria-hidden="true">{isRTL ? '←' : '→'}</span>
                </button>
              </div>
            </div>
          )}

          {!loading && data && !paidSuccess && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left: Summary & Invoice Breakdown */}
              <div className="lg:col-span-5 rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 space-y-5">
                <div className="flex items-center gap-2.5 font-black text-base text-[#0e1430]">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#eef0fa] text-[#0019a7]">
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
                      <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" />
                      <path d="M8 7h8M8 11h8M8 15h5" />
                    </svg>
                  </div>
                  <span>{copy.invoiceTitle}</span>
                </div>

                <div className="rounded-xl border border-[#e4e7f2] bg-[#f5f6fb] p-4 space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#6b7194]">
                    {copy.waybillRefLabel}
                  </div>
                  <div className="tl-ltr font-mono text-base font-black text-[#0019a7]">
                    {data?.trackingNumber}
                  </div>
                  <div className="flex items-center gap-1.5 pt-1 text-xs font-bold text-[#0e1430]">
                    <span>{data?.origin?.city || copy.defaultOrigin}</span>
                    <span className="font-black text-[#0019a7]" aria-hidden="true">
                      {isRTL ? '←' : '→'}
                    </span>
                    <span>{data?.destination?.city || copy.defaultDest}</span>
                  </div>
                  <div className="text-[11px] text-[#6b7194]">
                    {copy.carrierLabel}{' '}
                    <strong className="text-[#0e1430]">
                      {data?.carrierName || copy.defaultCarrier}
                    </strong>{' '}
                    • {data?.parcelsCount || 1} {copy.pcsUnit} ({data?.totalWeight || 1}{' '}
                    {copy.kgUnit})
                  </div>
                </div>

                <div className="space-y-2.5 border-t border-[#e4e7f2] pt-3 text-xs">
                  <div className="flex items-center justify-between text-[#6b7194]">
                    <span>{copy.baseFeeLabel}</span>
                    <span className="tl-ltr tl-tabular font-mono font-semibold text-[#0e1430]">
                      {baseFreight} {currency}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#6b7194]">
                    <span>{copy.surchargeLabel}</span>
                    <span className="tl-ltr tl-tabular font-mono font-semibold text-[#0e1430]">
                      {surchargeAmount} {currency}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-[#e4e7f2] pt-3 text-sm font-black text-[#0e1430]">
                    <span>{copy.totalPayableLabel}</span>
                    <span className="tl-ltr tl-tabular font-mono text-base text-[#0019a7]">
                      {formattedAmount} {currency}
                    </span>
                  </div>
                </div>
              </div>

              {/* Right: Payment Method Selector & Gateway Form */}
              <div className="lg:col-span-7 rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 space-y-5">
                <div className="flex items-center gap-2.5 font-black text-base text-[#0e1430]">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#eef0fa] text-[#0019a7]">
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
                      <rect x="2" y="5" width="20" height="14" rx="2" />
                      <line x1="2" y1="10" x2="22" y2="10" />
                    </svg>
                  </div>
                  <span>{copy.selectChannelTitle}</span>
                </div>

                {/* Payment Tabs */}
                <div
                  role="tablist"
                  aria-label={copy.selectChannelTitle}
                  className="grid grid-cols-3 gap-1.5 rounded-xl bg-[#f5f6fb] border border-[#e4e7f2] p-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={paymentMethod === 'KNET'}
                    onClick={() => setPaymentMethod('KNET')}
                    className={`rounded-[8px] px-3 py-2 text-xs font-bold transition-all ${
                      paymentMethod === 'KNET'
                        ? 'bg-[#0019a7] text-white tl-shadow-sm'
                        : 'text-[#6b7194] hover:text-[#0019a7]'
                    }`}
                  >
                    {copy.tabKnet}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={paymentMethod === 'CARD'}
                    onClick={() => setPaymentMethod('CARD')}
                    className={`rounded-[8px] px-3 py-2 text-xs font-bold transition-all ${
                      paymentMethod === 'CARD'
                        ? 'bg-[#0019a7] text-white tl-shadow-sm'
                        : 'text-[#6b7194] hover:text-[#0019a7]'
                    }`}
                  >
                    {copy.tabCard}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={paymentMethod === 'APPLE_PAY'}
                    onClick={() => setPaymentMethod('APPLE_PAY')}
                    className={`rounded-[8px] px-3 py-2 text-xs font-bold transition-all ${
                      paymentMethod === 'APPLE_PAY'
                        ? 'bg-[#0e1430] text-white tl-shadow-sm'
                        : 'text-[#6b7194] hover:text-[#0e1430]'
                    }`}
                  >
                     {copy.tabApplePay}
                  </button>
                </div>

                {error && (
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
                    <span>{error}</span>
                  </div>
                )}

                <form onSubmit={handlePay} className="space-y-4">
                  {paymentMethod === 'KNET' && (
                    <div className="space-y-3.5">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="checkout-knet-bank"
                          className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                        >
                          {copy.bankLabel}
                        </label>
                        <select
                          id="checkout-knet-bank"
                          value={knetBank}
                          onChange={(e) => setKnetBank(e.target.value)}
                          className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 text-sm font-medium text-[#0e1430] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                        >
                          {copy.banks.map((bank) => (
                            <option key={bank.value} value={bank.value}>
                              {bank.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="checkout-knet-card"
                          className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                        >
                          {copy.knetCardLabel}
                        </label>
                        <input
                          id="checkout-knet-card"
                          type="text"
                          dir="ltr"
                          value={cardNumber}
                          onChange={(e) => setCardNumber(e.target.value)}
                          placeholder={copy.knetCardPlaceholder}
                          className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 font-mono text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                          required
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="checkout-knet-expiry"
                            className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                          >
                            {copy.expiryLabel}
                          </label>
                          <input
                            id="checkout-knet-expiry"
                            type="text"
                            dir="ltr"
                            value={cardExpiry}
                            onChange={(e) => setCardExpiry(e.target.value)}
                            placeholder="MM/YY"
                            className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 font-mono text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label
                            htmlFor="checkout-knet-pin"
                            className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                          >
                            {copy.pinLabel}
                          </label>
                          <input
                            id="checkout-knet-pin"
                            type="password"
                            dir="ltr"
                            maxLength="4"
                            defaultValue="••••"
                            placeholder={copy.pinPlaceholder}
                            className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 font-mono text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                            required
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {paymentMethod === 'CARD' && (
                    <div className="space-y-3.5">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="checkout-card-name"
                          className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                        >
                          {copy.cardholderLabel}
                        </label>
                        <input
                          id="checkout-card-name"
                          type="text"
                          value={cardName}
                          onChange={(e) => setCardName(e.target.value)}
                          placeholder={copy.cardholderPlaceholder}
                          className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                          required
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="checkout-card-number"
                          className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                        >
                          {copy.cardNumberLabel}
                        </label>
                        <input
                          id="checkout-card-number"
                          type="text"
                          dir="ltr"
                          value={cardNumber}
                          onChange={(e) => setCardNumber(e.target.value)}
                          placeholder="4111 0000 0000 0000"
                          className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 font-mono text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                          required
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="checkout-card-expiry"
                            className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                          >
                            {copy.cardExpiryShortLabel}
                          </label>
                          <input
                            id="checkout-card-expiry"
                            type="text"
                            dir="ltr"
                            value={cardExpiry}
                            onChange={(e) => setCardExpiry(e.target.value)}
                            placeholder="MM/YY"
                            className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 font-mono text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                            required
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label
                            htmlFor="checkout-card-cvv"
                            className="block text-xs font-bold uppercase tracking-wider text-[#6b7194]"
                          >
                            {copy.cvvLabel}
                          </label>
                          <input
                            id="checkout-card-cvv"
                            type="password"
                            dir="ltr"
                            maxLength="4"
                            value={cardCvv}
                            onChange={(e) => setCardCvv(e.target.value)}
                            placeholder="123"
                            className="w-full rounded-[10px] border border-[#e4e7f2] bg-[#f5f6fb] px-3.5 py-2.5 font-mono text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition focus:border-[#0019a7] focus:bg-white focus:outline-none"
                            required
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {paymentMethod === 'APPLE_PAY' && (
                    <div className="rounded-xl border border-[#e4e7f2] bg-[#f5f6fb] p-8 text-center space-y-2">
                      <div className="text-4xl text-[#0e1430]"></div>
                      <div className="text-sm font-extrabold text-[#0e1430]">
                        {copy.applePayTitle}
                      </div>
                      <p className="mx-auto max-w-xs text-xs text-[#6b7194]">
                        {copy.applePayDesc}
                      </p>
                    </div>
                  )}

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={paying}
                      className={`inline-flex w-full items-center justify-center gap-2 rounded-[10px] px-6 py-3.5 text-sm font-bold text-white tl-shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        paymentMethod === 'APPLE_PAY'
                          ? 'bg-[#0e1430] hover:bg-black'
                          : 'bg-[#0019a7] hover:bg-[#00136f]'
                      }`}
                    >
                      {paying ? (
                        <>
                          <span
                            className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
                            aria-hidden="true"
                          />
                          <span>{copy.processingBtn}</span>
                        </>
                      ) : paymentMethod === 'APPLE_PAY' ? (
                        <span className="tl-tabular">
                           {copy.applePayBtn(formattedAmount, currency)}
                        </span>
                      ) : (
                        <span className="tl-tabular">
                          {copy.settleBtn(formattedAmount, currency)}
                        </span>
                      )}
                    </button>
                  </div>
                </form>

                <p className="text-center text-[11px] text-[#9aa0bd]">{copy.cbkNotice}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </PublicTrackingShell>
  );
};

export default PublicCheckoutPage;
