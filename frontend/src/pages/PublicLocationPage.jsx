import React, { useState, useEffect, useContext, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import GoogleAddressInput from '../components/GoogleAddressInput';
import LocationPicker from '../components/LocationPicker';
import TrackingTimeline from '../components/TrackingTimeline';
import { getApiBaseUrl } from '../utils/env';
import LanguageContext from '../context/LanguageContext';
import PublicTrackingShell, { WhatsAppIcon } from './public-tracking/PublicTrackingShell';
import { PUBLIC_TRACKING_COPY } from './public-tracking/copy';
import './public-tracking/publicTracking.css';

const countries = [
  { code: 'KW', name: 'Kuwait', nameAr: 'الكويت', flag: '🇰🇼' },
  { code: 'AE', name: 'United Arab Emirates', nameAr: 'الإمارات العربية المتحدة', flag: '🇦🇪' },
  { code: 'SA', name: 'Saudi Arabia', nameAr: 'المملكة العربية السعودية', flag: '🇸🇦' },
  { code: 'QA', name: 'Qatar', nameAr: 'قطر', flag: '🇶🇦' },
  { code: 'BH', name: 'Bahrain', nameAr: 'البحرين', flag: '🇧🇭' },
  { code: 'OM', name: 'Oman', nameAr: 'عُمان', flag: '🇴🇲' },
  { code: 'GB', name: 'United Kingdom', nameAr: 'المملكة المتحدة', flag: '🇬🇧' },
  { code: 'US', name: 'United States', nameAr: 'الولايات المتحدة', flag: '🇺🇸' },
];

const API_URL = getApiBaseUrl();
const DEFAULT_KUWAIT_COORDS = [47.9774, 29.3759]; // [lng, lat]
const WHATSAPP_SUPPORT_URL =
  'https://wa.me/96569095959?text=Hello%20Target%20Logistics%2C%20I%20need%20assistance%20with%20my%20delivery%20location';

const normalizeDigits = (input) =>
  String(input || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));

const safeJson = async (response) => {
  try {
    return await response.json();
  } catch {
    return {};
  }
};

const extractValidCoordinates = (loc) => {
  if (!loc || typeof loc !== 'object') return null;
  if (loc.longitude != null && loc.latitude != null) {
    const lng = Number(loc.longitude);
    const lat = Number(loc.latitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      return [lng, lat];
    }
  }
  if (Array.isArray(loc.coordinates) && loc.coordinates.length === 2) {
    const lng = Number(loc.coordinates[0]);
    const lat = Number(loc.coordinates[1]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
      return [lng, lat];
    }
  }
  return null;
};

const buildAddressData = (dest = {}, fallbackLoc = null, defaultToKuwait = false) => {
  const safeDest = dest && typeof dest === 'object' && !Array.isArray(dest) ? dest : {};
  const coords =
    extractValidCoordinates(safeDest) ||
    extractValidCoordinates(fallbackLoc) ||
    (defaultToKuwait ? [...DEFAULT_KUWAIT_COORDS] : null);
  const countryCode = safeDest.countryCode || 'KW';
  const matchedCountry = countries.find((c) => c.code === countryCode);

  return {
    formattedAddress: safeDest.formattedAddress || safeDest.address || '',
    streetLines: Array.isArray(safeDest.streetLines)
      ? safeDest.streetLines
      : [safeDest.formattedAddress || safeDest.address || '', ''],
    city: safeDest.city || '',
    state: safeDest.state || '',
    postalCode: safeDest.postalCode || '',
    countryCode,
    country: safeDest.country || matchedCountry?.name || 'Kuwait',
    unitNumber: safeDest.unitNumber || '',
    buildingName: safeDest.buildingName || '',
    landmark: safeDest.landmark || '',
    deliveryNotes: safeDest.deliveryNotes || safeDest.notes || '',
    coordinates: coords,
  };
};

const LOCATION_COPY = {
  en: {
    pageTitle: 'Confirm Delivery Location | Target Logistics',
    pageTitleWithCode: (code) => `Confirm Location ${code} | Target Logistics`,
    loading: 'Loading GPS dispatch location...',
    loadingSub: 'Preparing your delivery coordinates and verification status...',
    expiredTitle: 'Location Link Expired',
    expiredDesc: 'This self-service location link has expired or the delivery pin has already been confirmed.',
    expiredHelp: 'If your delivery location requires changes or you need driver assistance, please contact our support team.',
    contactWhatsapp: 'Contact Support on WhatsApp',
    trackConsignment: 'Track Consignment',
    invalidTitle: 'Invalid Location Link',
    returnTracking: 'Return to Tracking',
    confirmedTitle: 'Location Confirmed!',
    confirmedDesc: 'Your exact delivery GPS coordinates have been relayed to the assigned courier driver.',
    waybill: 'Waybill:',
    confirmedPin: 'Confirmed Delivery Pin:',
    building: 'Building:',
    unit: 'Unit',
    viewLiveTracker: 'View Live Consignment Tracker',
    backToConsignment: 'Back to Consignment',
    tokenModeTitle: 'Customer Location Confirmation',
    tokenModeHeroSubtitle: 'Confirm or adjust your exact map pin and Kuwait address for faster courier delivery.',
    otpModeTitle: 'Receiver GPS Confirmation',
    otpModeHeroSubtitle: 'Verify your registered mobile number via WhatsApp to unlock and confirm the delivery map pin.',
    recipient: 'Recipient:',
    whatsappVerifiedLink: 'WhatsApp Verified Link',
    whatsappVerifiedDesc: 'Please confirm or adjust your exact map pin and address so the courier can deliver your shipment accurately.',
    privacyDesc: 'To protect recipient privacy, enter the registered receiver mobile number and verify with a WhatsApp OTP to unlock the map pin.',
    steps: {
      phone: '1. Verify Phone',
      otp: '2. Enter OTP',
      pin: '3. Pin Location',
    },
    missingReceiverPhone: 'No receiver mobile number is registered on this shipment. Please contact Target Logistics support to update your delivery location.',
    phoneHintPrefix: 'Enter the full receiver mobile number ending in',
    phoneHintGeneric: 'Enter the full receiver mobile number registered on this shipment.',
    phoneLabel: 'Full Receiver Mobile Number',
    sendOtpBtn: 'Verify & Send WhatsApp OTP',
    sendingOtp: 'Verifying & Sending OTP...',
    otpSentTo: 'Verification code sent via WhatsApp to',
    otpPromptFallback: 'Enter the 6-digit OTP sent to your WhatsApp:',
    devHintPrefix: '[DEV HINT] Test OTP:',
    otpLabel: '6-Digit Verification Code',
    otpPlaceholder: 'e.g. 123456',
    verifyOtpBtn: 'Verify OTP & Unlock Map Pin',
    verifyingOtp: 'Verifying...',
    changePhoneBtn: 'Change Phone / Resend',
    otpVerifiedProceed: 'OTP Verified - Proceed to Pin Address',
    updateHeading: 'Update Delivery GPS & Address',
    updateSubheading: 'Drag the pin on the map or type your PACI / address below to assist the driver.',
    searchPlaceLabel: 'Search Place or Landmark',
    searchPlacePlaceholder: 'Search place in Kuwait...',
    streetLabel: 'Street Address / Block',
    streetPlaceholder: 'e.g. Block 4, Street 12, Building 8',
    unitLabel: 'Unit / Floor',
    unitPlaceholder: 'e.g. Apt 4B, Floor 2',
    buildingLabel: 'Building / PACI No',
    buildingPlaceholder: 'e.g. Al-Bader Tower / PACI',
    cityLabel: 'City / Area',
    cityPlaceholder: 'e.g. Salmiya, Hawalli',
    governorateLabel: 'Governorate',
    governoratePlaceholder: 'e.g. Capital, Hawalli',
    postalCodeLabel: 'Postal Code',
    postalCodePlaceholder: 'e.g. 13000',
    countryLabel: 'Country',
    notesLabel: 'Driver Delivery Notes',
    notesPlaceholder: 'Near mosque, call before arrival, gate code 1234...',
    cancel: 'Cancel',
    confirmLocation: 'Confirm Exact Location',
    confirming: 'Confirming...',
    errors: {
      expired: 'This delivery location link has expired.',
      loadFailed: 'Failed to load delivery location details.',
      consignmentFailed: 'Failed to load consignment.',
      network: 'Network error. Please try again later.',
      phoneRequired: 'Please enter the receiver mobile number to verify.',
      phoneTooShort: 'Please enter the full receiver mobile number (not just the last 4 digits).',
      sendOtpFailed: 'Failed to send OTP verification code.',
      sendOtpNetwork: 'Failed to send WhatsApp verification code.',
      verifyOtpFailed: 'Invalid 6-digit OTP code.',
      verifyOtpNetwork: 'Failed to verify OTP code.',
      submitPinFailed: 'Failed to submit delivery pin.',
      updateFailed: 'Failed to update location.',
      submitNetwork: 'Failed to submit location update. Please try again.',
      PHONE_REQUIRED: 'Please enter the receiver mobile number to verify.',
      PHONE_MISMATCH: 'The mobile number entered does not match the registered receiver phone number.',
      RECEIVER_PHONE_MISSING: 'No recipient phone number found on shipment.',
      TOO_MANY_PHONE_ATTEMPTS: 'Too many incorrect phone attempts. Please try again later.',
      OTP_COOLDOWN: 'A verification code was just sent. Please wait 30 seconds before requesting another.',
      OTP_DISPATCH_BLOCKED: 'Unable to send verification code right now. Please try again later.',
      SHIPMENT_NOT_FOUND: 'Shipment not found.',
    },
  },
  ar: {
    pageTitle: 'تأكيد موقع التسليم | الهدف المتحد للخدمات اللوجستية',
    pageTitleWithCode: (code) => `تأكيد موقع ${code} | الهدف المتحد للخدمات اللوجستية`,
    loading: 'جاري تحميل بيانات موقع التوصيل...',
    loadingSub: 'جاري تجهيز إحداثيات التسليم وحالة التحقق...',
    expiredTitle: 'انتهت صلاحية رابط الموقع',
    expiredDesc: 'انتهت صلاحية رابط تحديد الموقع الذاتي أو تم تأكيد موقع التسليم بالفعل.',
    expiredHelp: 'إذا كان موقع التسليم يحتاج إلى تعديل أو كنت بحاجة إلى مساعدة المندوب، يرجى التواصل مع فريق الدعم.',
    contactWhatsapp: 'تواصل مع الدعم عبر واتساب',
    trackConsignment: 'تتبع الشحنة',
    invalidTitle: 'رابط موقع غير صالح',
    returnTracking: 'العودة إلى التتبع',
    confirmedTitle: 'تم تأكيد الموقع بنجاح!',
    confirmedDesc: 'تم إرسال إحداثيات GPS الدقيقة للتسليم إلى المندوب المختص.',
    waybill: 'رقم البوليصة:',
    confirmedPin: 'موقع التسليم المؤكد:',
    building: 'المبنى:',
    unit: 'الوحدة',
    viewLiveTracker: 'عرض التتبع المباشر للشحنة',
    backToConsignment: 'العودة للشحنة',
    tokenModeTitle: 'تأكيد موقع العميل',
    tokenModeHeroSubtitle: 'قم بتأكيد أو تعديل الدبوس على الخريطة والعنوان لتسهيل وصول المندوب.',
    otpModeTitle: 'تأكيد موقع المستلم عبر GPS',
    otpModeHeroSubtitle: 'تحقق من رقم هاتفك المسجل عبر واتساب لفتح الخريطة وتأكيد موقع التوصيل.',
    recipient: 'المستلم:',
    whatsappVerifiedLink: 'رابط موثق عبر واتساب',
    whatsappVerifiedDesc: 'يرجى تأكيد أو تعديل الدبوس على الخريطة والعنوان ليتمكن المندوب من التوصيل بدقة.',
    privacyDesc: 'لحماية خصوصية المستلم، أدخل رقم هاتف المستلم المسجل ثم تحقق عبر رمز واتساب لفتح الخريطة.',
    steps: {
      phone: '١. تأكيد الهاتف',
      otp: '٢. رمز التحقق',
      pin: '٣. تحديد الموقع',
    },
    missingReceiverPhone: 'لا يوجد رقم هاتف مستلم مسجل على هذه الشحنة. يرجى التواصل مع دعم الهدف المتحد لتحديث موقع التسليم.',
    phoneHintPrefix: 'أدخل رقم هاتف المستلم الكامل المنتهي بـ',
    phoneHintGeneric: 'أدخل رقم هاتف المستلم الكامل المسجل على هذه الشحنة.',
    phoneLabel: 'رقم هاتف المستلم الكامل',
    sendOtpBtn: 'تحقق وأرسل رمز واتساب',
    sendingOtp: 'جاري التحقق وإرسال الرمز...',
    otpSentTo: 'تم إرسال رمز التحقق عبر واتساب إلى',
    otpPromptFallback: 'أدخل رمز التحقق المكون من 6 أرقام المرسل إلى واتساب:',
    devHintPrefix: '[وضع التطوير] رمز الاختبار:',
    otpLabel: 'رمز التحقق (6 أرقام)',
    otpPlaceholder: 'مثال: 123456',
    verifyOtpBtn: 'تحقق من الرمز وافتح الخريطة',
    verifyingOtp: 'جاري التحقق...',
    changePhoneBtn: 'تغيير الهاتف / إعادة الإرسال',
    otpVerifiedProceed: 'تم التحقق - المتابعة لتحديد الموقع',
    updateHeading: 'تحديث موقع التسليم والعنوان',
    updateSubheading: 'اسحب الدبوس على الخريطة أو ابحث بالرقم الآلي (PACI) / العنوان لمساعدة المندوب.',
    searchPlaceLabel: 'ابحث عن موقع أو معلم',
    searchPlacePlaceholder: 'ابحث عن عنوان في الكويت...',
    streetLabel: 'الشارع / القطعة',
    streetPlaceholder: 'مثال: قطعة 4، شارع 12، مبنى 8',
    unitLabel: 'الشقة / الطابق',
    unitPlaceholder: 'مثال: شقة 4، الدور 2',
    buildingLabel: 'المبنى / الرقم الآلي PACI',
    buildingPlaceholder: 'مثال: برج البدر / الرقم الآلي',
    cityLabel: 'المدينة / المنطقة',
    cityPlaceholder: 'مثال: السالمية، حولي',
    governorateLabel: 'المحافظة',
    governoratePlaceholder: 'مثال: العاصمة، حولي',
    postalCodeLabel: 'الرمز البريدي',
    postalCodePlaceholder: 'مثال: 13000',
    countryLabel: 'الدولة',
    notesLabel: 'ملاحظات التوصيل للمندوب',
    notesPlaceholder: 'بالقرب من المسجد، الاتصال قبل الوصول، رمز البوابة...',
    cancel: 'إلغاء',
    confirmLocation: 'تأكيد الموقع الدقيق',
    confirming: 'جاري التأكيد...',
    errors: {
      expired: 'انتهت صلاحية رابط تحديد الموقع.',
      loadFailed: 'تعذر تحميل تفاصيل موقع التسليم.',
      consignmentFailed: 'تعذر تحميل بيانات الشحنة.',
      network: 'خطأ في الاتصال. يرجى المحاولة لاحقاً.',
      phoneRequired: 'يرجى إدخال رقم هاتف المستلم للتحقق.',
      phoneTooShort: 'يرجى إدخال رقم الهاتف الكامل (وليس آخر ٤ أرقام فقط).',
      sendOtpFailed: 'تعذر إرسال رمز التحقق.',
      sendOtpNetwork: 'تعذر إرسال رمز التحقق عبر واتساب.',
      verifyOtpFailed: 'رمز التحقق المكون من 6 أرقام غير صحيح.',
      verifyOtpNetwork: 'تعذر التحقق من رمز OTP.',
      submitPinFailed: 'تعذر إرسال موقع التسليم.',
      updateFailed: 'تعذر تحديث الموقع.',
      submitNetwork: 'تعذر إرسال تحديث الموقع. يرجى المحاولة مرة أخرى.',
      PHONE_REQUIRED: 'يرجى إدخال رقم هاتف المستلم للتحقق.',
      PHONE_MISMATCH: 'رقم الهاتف المدخل لا يطابق رقم هاتف المستلم المسجل.',
      RECEIVER_PHONE_MISSING: 'لا يوجد رقم هاتف مستلم مسجل على هذه الشحنة.',
      TOO_MANY_PHONE_ATTEMPTS: 'عدد كبير جداً من محاولات الهاتف غير الصحيحة. يرجى المحاولة لاحقاً.',
      OTP_COOLDOWN: 'تم إرسال رمز تحقق للتو. يرجى الانتظار 30 ثانية قبل طلب رمز جديد.',
      OTP_DISPATCH_BLOCKED: 'تعذر إرسال رمز التحقق حالياً. يرجى المحاولة لاحقاً.',
      SHIPMENT_NOT_FOUND: 'لم يتم العثور على الشحنة.',
    },
  },
};

const resolveApiError = (data, fallbackMessage, lang, copy) => {
  const code = data?.code;
  if (lang === 'ar') {
    return (code && copy.errors[code]) || data?.error?.message || data?.error || fallbackMessage;
  }
  return data?.error?.message || data?.error || (code && copy.errors[code]) || fallbackMessage;
};

const INPUT_CLASS =
  'w-full rounded-[10px] border border-[#e4e7f2] bg-white px-3.5 py-2.5 text-sm font-medium text-[#0e1430] placeholder:text-[#9aa0bd] transition-colors focus:border-[#0019a7] focus:outline-none';
const LABEL_CLASS = 'block text-xs font-bold text-[#6b7194] uppercase tracking-wider mb-1.5';

const LocationHeroBand = ({ title, subtitle, backTo, backLabel, trackingNumber, recipientName, recipientLabel, isRTL }) => (
  <section
    className="tl-triangle-cluster overflow-hidden text-white"
    style={{ '--tl-cluster-size': '150px' }}
  >
    <div
      className="tl-hero-vignette absolute inset-0 -z-[1] pointer-events-none"
      aria-hidden="true"
    />
    <div className="mx-auto max-w-6xl px-4 pt-8 pb-16 sm:px-6 sm:pt-10 sm:pb-20">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <Link
          to={backTo}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/10 px-3.5 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white hover:text-[#0019a7]"
        >
          <span aria-hidden="true">{isRTL ? '→' : '←'}</span>
          <span>{backLabel}</span>
        </Link>

        {(trackingNumber || recipientName) && (
          <div className="flex flex-wrap items-center gap-2">
            {trackingNumber && (
              <span
                dir="ltr"
                className="tl-ltr inline-flex items-center rounded-full border border-white/25 bg-white/15 px-3 py-1 font-mono text-xs font-bold text-white"
              >
                {trackingNumber}
              </span>
            )}
            {recipientName && (
              <span className="inline-flex items-center rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-semibold text-white/95">
                {recipientLabel} <strong className="ms-1 font-bold">{recipientName}</strong>
              </span>
            )}
          </div>
        )}
      </div>

      <div className="max-w-2xl">
        <h1 className="tl-h1 font-black text-white">{title}</h1>
        {subtitle && (
          <p className="mt-2.5 text-sm sm:text-base text-white/85 leading-relaxed max-w-xl">
            {subtitle}
          </p>
        )}
      </div>
    </div>
  </section>
);

export const PublicLocationPage = () => {
  const { token: routeToken, trackingNumber: routeTrackingNumber } = useParams();
  const token = routeToken || (typeof window !== 'undefined' ? window.location.hash.slice(1) : '');
  const isTokenMode = Boolean(token);

  const langCtx = useContext(LanguageContext);
  const lang = langCtx?.lang === 'ar' ? 'ar' : 'en';
  const isRTL = lang === 'ar';
  const copy = LOCATION_COPY[lang];
  const shellCopy = PUBLIC_TRACKING_COPY[lang];
  const toggleLanguage = langCtx?.toggleLanguage;

  const langRef = useRef(lang);
  langRef.current = lang;

  const [shipment, setShipment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isExpired, setIsExpired] = useState(false);

  const [updating, setUpdating] = useState(false);
  const [success, setSuccess] = useState(false);
  const [userMode, setUserMode] = useState(isTokenMode ? 'update' : 'view'); // 'view' | 'update'

  const [addressData, setAddressData] = useState(() => buildAddressData({}, null, true));

  // Pre-OTP Phone Verification & OTP State
  const [otpStep, setOtpStep] = useState(isTokenMode ? 'verified' : 'initial'); // 'initial' | 'sent' | 'verified'
  const [phoneInput, setPhoneInput] = useState('');
  const [maskedSentPhone, setMaskedSentPhone] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpToken, setOtpToken] = useState(null);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [otpMessage, setOtpMessage] = useState('');
  const [devOtpHint, setDevOtpHint] = useState('');

  const effectiveTracking = shipment?.trackingNumber || routeTrackingNumber || '';
  const hasReceiverPhone = shipment?.hasReceiverPhone !== false;
  const maskedPhoneDisplay =
    shipment?.receiverPhoneMasked ||
    (shipment?.receiverPhoneLast4 ? `****${shipment.receiverPhoneLast4}` : null);
  const dialCodeHint = shipment?.receiverCountryDialCode || '+965';
  const trackBackUrl = effectiveTracking ? `/track/${encodeURIComponent(effectiveTracking)}` : '/track';

  useEffect(() => {
    document.title = effectiveTracking
      ? copy.pageTitleWithCode(effectiveTracking)
      : copy.pageTitle;
  }, [copy, effectiveTracking]);

  useEffect(() => {
    if (routeToken && typeof window !== 'undefined') {
      window.history.replaceState(null, '', `/location#${encodeURIComponent(routeToken)}`);
    }
    let isMounted = true;
    const loadData = async () => {
      const currentLang = langRef.current;
      const currentCopy = LOCATION_COPY[currentLang];
      setLoading(true);
      setError(null);
      setIsExpired(false);
      try {
        if (token) {
          // Public single-use token access (no OTP required)
          let response = await fetch(`${API_URL}/public/location`, { headers: { 'X-Location-Token': token } });
          if (response.status === 404) {
            // Fallback to route alias if proxy strips /shipments
            response = await fetch(`${API_URL}/public/shipments/location`, { headers: { 'X-Location-Token': token } });
          }

          if (response.status === 410) {
            if (isMounted) {
              setIsExpired(true);
              setError(currentCopy.errors.expired);
            }
            return;
          }

          const data = await safeJson(response);
          if (!response.ok || !data.success) {
            if (isMounted) {
              setError(resolveApiError(data, currentCopy.errors.loadFailed, currentLang, currentCopy));
            }
            return;
          }

          if (isMounted) {
            const dest =
              data.currentDestination ||
              data.destination ||
              data.data?.currentDestination ||
              data.data?.destination ||
              {};
            const trackNo = data.trackingNumber || data.data?.trackingNumber || '';
            const recName = data.recipientName || data.data?.recipientName || dest.contactPerson || '';

            setShipment({
              trackingNumber: trackNo,
              recipientName: recName,
              status: data.status || data.data?.status || 'out_for_delivery',
              destination: dest,
              history: data.history || data.data?.history || [],
            });

            setAddressData(buildAddressData(dest, null, true));
            // Authenticated by token: proceed straight to map pin interface
            setOtpStep('verified');
            setUserMode('update');
          }
        } else if (routeTrackingNumber) {
          // Pre-OTP + OTP access
          const response = await fetch(`${API_URL}/public/shipments/${encodeURIComponent(routeTrackingNumber)}`);
          const data = await safeJson(response);

          if (isMounted) {
            if (response.ok && data.success) {
              setShipment(data.data);
              setAddressData(
                buildAddressData(data.data?.destination, data.data?.currentLocation, true)
              );
            } else {
              setError(resolveApiError(data, currentCopy.errors.consignmentFailed, currentLang, currentCopy));
            }
          }
        }
      } catch {
        if (isMounted) {
          setError(currentCopy.errors.network);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    loadData();
    return () => {
      isMounted = false;
    };
  }, [token, routeTrackingNumber]);

  const reverseGeocode = async (lat, lng) => {
    if (typeof window === 'undefined' || !window.google?.maps?.Geocoder) return;
    const geocoder = new window.google.maps.Geocoder();
    try {
      const response = await geocoder.geocode({ location: { lat, lng } });
      if (response.results?.[0]) {
        const result = response.results[0];
        setAddressData((prev) => ({
          ...prev,
          formattedAddress: result.formatted_address,
          coordinates: [lng, lat],
        }));
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleAddressSelect = (data) => {
    const newData = { ...data };
    if (!newData.coordinates && newData.latitude != null && newData.longitude != null) {
      newData.coordinates = [Number(newData.longitude), Number(newData.latitude)];
    }
    if (!Array.isArray(newData.streetLines)) {
      newData.streetLines = [newData.formattedAddress || '', ''];
    }
    setAddressData((prev) => ({ ...prev, ...newData }));
  };

  const handleLocationPickerChange = (location) => {
    setAddressData((prev) => ({ ...prev, coordinates: [location.lng, location.lat] }));
    reverseGeocode(location.lat, location.lng);
  };

  const handleFieldChange = (field, value) => {
    setAddressData((prev) => {
      if (field === 'countryCode') {
        const matched = countries.find((c) => c.code === value);
        return {
          ...prev,
          countryCode: value,
          country: matched ? matched.name : prev.country,
        };
      }
      if (field === 'landmark') {
        return { ...prev, landmark: value, deliveryNotes: value };
      }
      return { ...prev, [field]: value };
    });
  };

  const handleSendOtp = async () => {
    if (!hasReceiverPhone) {
      setError(copy.errors.RECEIVER_PHONE_MISSING);
      return;
    }

    const trimmedPhone = phoneInput.trim();
    const digitsOnly = normalizeDigits(trimmedPhone).replace(/\D/g, '');

    if (!trimmedPhone || digitsOnly.length === 0) {
      setError(copy.errors.phoneRequired);
      return;
    }

    if (digitsOnly.length < 7) {
      setError(copy.errors.phoneTooShort);
      return;
    }

    setSendingOtp(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_URL}/public/shipments/${encodeURIComponent(effectiveTracking)}/location/send-otp`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: trimmedPhone }),
        }
      );
      const data = await safeJson(response);
      if (response.ok && data.success) {
        setOtpStep('sent');
        setOtpMessage(data.message || '');
        setMaskedSentPhone(data.maskedPhone || maskedPhoneDisplay || '');
        if (data.devOtp) setDevOtpHint(data.devOtp);
      } else {
        setError(resolveApiError(data, copy.errors.sendOtpFailed, lang, copy));
      }
    } catch {
      setError(copy.errors.sendOtpNetwork);
    } finally {
      setSendingOtp(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!otpInput || otpInput.length < 6) return;
    setVerifyingOtp(true);
    setError(null);
    try {
      const response = await fetch(
        `${API_URL}/public/shipments/${encodeURIComponent(effectiveTracking)}/location/verify-otp`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ otp: otpInput }),
        }
      );
      const data = await safeJson(response);
      if (response.ok && data.success) {
        setOtpStep('verified');
        setOtpToken(data.otpToken);
        setAddressData((prev) => ({
          ...prev,
          coordinates: extractValidCoordinates(prev) || [...DEFAULT_KUWAIT_COORDS],
        }));
        setUserMode('update');
      } else {
        setError(resolveApiError(data, copy.errors.verifyOtpFailed, lang, copy));
      }
    } catch {
      setError(copy.errors.verifyOtpNetwork);
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleChangePhone = () => {
    setOtpStep('initial');
    setOtpInput('');
    setOtpMessage('');
    setDevOtpHint('');
    setError(null);
  };

  const handleSubmit = async () => {
    if (!addressData) return;
    setUpdating(true);
    setError(null);

    const coords = extractValidCoordinates(addressData) || [...DEFAULT_KUWAIT_COORDS];
    const [lng, lat] = coords;
    const resolvedAddress = addressData.formattedAddress || addressData.streetLines?.[0] || '';
    const resolvedNotes = addressData.deliveryNotes || addressData.landmark || '';

    try {
      if (isTokenMode) {
        const tokenPayload = {
          coordinates: [lng, lat],
          latitude: lat,
          longitude: lng,
          formattedAddress: resolvedAddress,
          address: resolvedAddress,
          streetLines: addressData.streetLines,
          city: addressData.city,
          state: addressData.state,
          postalCode: addressData.postalCode,
          countryCode: addressData.countryCode,
          country: addressData.country,
          unitNumber: addressData.unitNumber,
          buildingName: addressData.buildingName,
          landmark: addressData.landmark,
          deliveryNotes: resolvedNotes,
          notes: resolvedNotes,
        };

        let response = await fetch(`${API_URL}/public/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Location-Token': token },
          body: JSON.stringify(tokenPayload),
        });

        if (response.status === 404) {
          response = await fetch(`${API_URL}/public/shipments/location`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Location-Token': token },
            body: JSON.stringify(tokenPayload),
          });
        }

        if (response.status === 410) {
          setIsExpired(true);
          setError(copy.errors.expired);
          return;
        }

        const data = await safeJson(response);
        if (response.ok && data.success) {
          setSuccess(true);
        } else {
          setError(resolveApiError(data, copy.errors.submitPinFailed, lang, copy));
        }
      } else {
        const response = await fetch(
          `${API_URL}/public/shipments/${encodeURIComponent(effectiveTracking)}/location`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              coordinates: [lng, lat],
              latitude: lat,
              longitude: lng,
              formattedAddress: resolvedAddress,
              address: resolvedAddress,
              streetLines: addressData.streetLines,
              city: addressData.city,
              state: addressData.state,
              postalCode: addressData.postalCode,
              countryCode: addressData.countryCode,
              country: addressData.country,
              unitNumber: addressData.unitNumber,
              buildingName: addressData.buildingName,
              landmark: addressData.landmark,
              deliveryNotes: resolvedNotes,
              otpToken,
            }),
          }
        );
        const data = await safeJson(response);
        if (response.ok && data.success) {
          setSuccess(true);
        } else {
          setError(resolveApiError(data, copy.errors.updateFailed, lang, copy));
        }
      }
    } catch {
      setError(copy.errors.submitNetwork);
    } finally {
      setUpdating(false);
    }
  };

  if (loading) {
    return (
      <PublicTrackingShell lang={lang} copy={shellCopy} onToggleLanguage={toggleLanguage}>
        <LocationHeroBand
          title={isTokenMode ? copy.tokenModeTitle : copy.otpModeTitle}
          subtitle={copy.loadingSub}
          backTo={trackBackUrl}
          backLabel={copy.backToConsignment}
          trackingNumber={effectiveTracking}
          isRTL={isRTL}
        />
        <div className="tl-doodle flex-1">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 -mt-10 pb-16 relative z-10">
            <div
              role="status"
              aria-live="polite"
              className="rounded-[18px] bg-white border border-[#e4e7f2] p-10 sm:p-12 tl-shadow-md flex flex-col items-center justify-center text-center gap-3"
            >
              <div
                className="h-10 w-10 rounded-full border-[3px] border-[#eef0fa] border-t-[#0019a7] animate-spin"
                aria-hidden="true"
              />
              <p className="text-base font-extrabold text-[#0e1430]">{copy.loading}</p>
            </div>
          </div>
        </div>
      </PublicTrackingShell>
    );
  }

  if (isExpired) {
    return (
      <PublicTrackingShell lang={lang} copy={shellCopy} onToggleLanguage={toggleLanguage}>
        <LocationHeroBand
          title={isTokenMode ? copy.tokenModeTitle : copy.otpModeTitle}
          subtitle={isTokenMode ? copy.tokenModeHeroSubtitle : copy.otpModeHeroSubtitle}
          backTo={trackBackUrl}
          backLabel={copy.backToConsignment}
          trackingNumber={effectiveTracking}
          isRTL={isRTL}
        />
        <div className="tl-doodle flex-1">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 -mt-10 pb-16 relative z-10">
            <div className="max-w-lg mx-auto rounded-[18px] bg-white border border-[#e4e7f2] p-8 sm:p-10 tl-shadow-md text-center space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-[#fffbeb] text-[#d97706] flex items-center justify-center mx-auto">
                <span className="material-symbols-outlined text-4xl">schedule</span>
              </div>
              <h2 className="text-2xl font-black text-[#0e1430]">{copy.expiredTitle}</h2>
              <p className="text-xs sm:text-sm text-[#6b7194] leading-relaxed">{copy.expiredDesc}</p>
              <div className="p-3.5 bg-[#f5f6fb] border border-[#e4e7f2] rounded-xl text-xs text-[#6b7194]">
                {copy.expiredHelp}
              </div>
              <div className="pt-2 space-y-2.5">
                <a
                  href={WHATSAPP_SUPPORT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-3 text-xs font-bold text-white transition-colors hover:bg-[#00136f]"
                >
                  <WhatsAppIcon className="w-4 h-4 text-[#25D366]" />
                  <span>{copy.contactWhatsapp}</span>
                </a>
                <Link
                  to="/track"
                  className="inline-flex w-full items-center justify-center rounded-[10px] border border-[#e4e7f2] bg-white px-4 py-2.5 text-xs font-bold text-[#0e1430] transition-colors hover:bg-[#eef0fa] hover:text-[#0019a7]"
                >
                  {copy.trackConsignment}
                </Link>
              </div>
            </div>
          </div>
        </div>
      </PublicTrackingShell>
    );
  }

  if (error && !shipment) {
    return (
      <PublicTrackingShell lang={lang} copy={shellCopy} onToggleLanguage={toggleLanguage}>
        <LocationHeroBand
          title={isTokenMode ? copy.tokenModeTitle : copy.otpModeTitle}
          subtitle={isTokenMode ? copy.tokenModeHeroSubtitle : copy.otpModeHeroSubtitle}
          backTo="/track"
          backLabel={copy.returnTracking}
          trackingNumber={effectiveTracking}
          isRTL={isRTL}
        />
        <div className="tl-doodle flex-1">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 -mt-10 pb-16 relative z-10">
            <div className="max-w-lg mx-auto rounded-[18px] bg-white border border-[#dc2626]/25 p-8 sm:p-10 tl-shadow-md text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-[#fef2f2] text-[#dc2626] flex items-center justify-center mx-auto">
                <span className="material-symbols-outlined text-3xl">link_off</span>
              </div>
              <h2 className="text-xl font-black text-[#0e1430]">{copy.invalidTitle}</h2>
              <p className="text-sm font-medium text-[#dc2626]">{error}</p>
              <div className="pt-2">
                <Link
                  to="/track"
                  className="inline-flex items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-2.5 text-xs font-bold text-white transition-colors hover:bg-[#00136f]"
                >
                  <span>{copy.returnTracking}</span>
                  <span aria-hidden="true">{isRTL ? '←' : '→'}</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </PublicTrackingShell>
    );
  }

  if (success) {
    return (
      <PublicTrackingShell lang={lang} copy={shellCopy} onToggleLanguage={toggleLanguage}>
        <LocationHeroBand
          title={isTokenMode ? copy.tokenModeTitle : copy.otpModeTitle}
          subtitle={isTokenMode ? copy.tokenModeHeroSubtitle : copy.otpModeHeroSubtitle}
          backTo={trackBackUrl}
          backLabel={copy.backToConsignment}
          trackingNumber={effectiveTracking}
          recipientName={shipment?.recipientName}
          recipientLabel={copy.recipient}
          isRTL={isRTL}
        />
        <div className="tl-doodle flex-1">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 -mt-10 pb-16 relative z-10">
            <div className="max-w-lg mx-auto rounded-[18px] bg-white border border-[#e4e7f2] p-8 sm:p-10 tl-shadow-md text-center space-y-5">
              <div className="w-16 h-16 rounded-2xl bg-[#ecfdf5] text-[#059669] flex items-center justify-center mx-auto">
                <span className="material-symbols-outlined text-4xl">check_circle</span>
              </div>
              <div>
                <h2 className="text-2xl font-black text-[#0e1430]">{copy.confirmedTitle}</h2>
                <p className="text-xs sm:text-sm text-[#6b7194] mt-1.5">{copy.confirmedDesc}</p>
              </div>
              {effectiveTracking && (
                <div className="p-3 bg-[#eef0fa] border border-[#e4e7f2] rounded-xl font-mono text-xs text-[#0019a7]">
                  {copy.waybill} <strong dir="ltr">{effectiveTracking}</strong>
                </div>
              )}
              {(addressData.formattedAddress || addressData.streetLines?.[0]) && (
                <div className="text-xs text-[#6b7194] bg-[#f5f6fb] border border-[#e4e7f2] p-3.5 rounded-xl text-start space-y-1">
                  <div className="font-bold text-[#0e1430] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-sm text-[#0019a7]">pin_drop</span>
                    {copy.confirmedPin}
                  </div>
                  <div className="truncate font-medium text-[#0e1430]">
                    {addressData.formattedAddress || addressData.streetLines?.[0]}
                  </div>
                  {addressData.buildingName && (
                    <div className="text-[#6b7194] text-[11px]">
                      {copy.building} {addressData.buildingName}{' '}
                      {addressData.unitNumber ? `(${copy.unit} ${addressData.unitNumber})` : ''}
                    </div>
                  )}
                </div>
              )}
              <div className="pt-2">
                <Link
                  to={trackBackUrl}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-3 text-xs font-bold text-white transition-colors hover:bg-[#00136f]"
                >
                  <span>{copy.viewLiveTracker}</span>
                  <span aria-hidden="true">{isRTL ? '←' : '→'}</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </PublicTrackingShell>
    );
  }

  const activeStepNumber = userMode === 'update' || otpStep === 'verified' ? 3 : otpStep === 'sent' ? 2 : 1;

  return (
    <PublicTrackingShell lang={lang} copy={shellCopy} onToggleLanguage={toggleLanguage}>
      <LocationHeroBand
        title={isTokenMode ? copy.tokenModeTitle : copy.otpModeTitle}
        subtitle={isTokenMode ? copy.tokenModeHeroSubtitle : copy.otpModeHeroSubtitle}
        backTo={trackBackUrl}
        backLabel={copy.backToConsignment}
        trackingNumber={effectiveTracking}
        recipientName={shipment?.recipientName}
        recipientLabel={copy.recipient}
        isRTL={isRTL}
      />

      <div className="tl-doodle flex-1">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 -mt-10 pb-16 relative z-10 space-y-6">
          {!isTokenMode && (
            <nav aria-label="Verification steps" className="max-w-2xl mx-auto w-full">
              <ol className="grid grid-cols-3 gap-2.5">
                {[
                  { num: 1, label: copy.steps.phone },
                  { num: 2, label: copy.steps.otp },
                  { num: 3, label: copy.steps.pin },
                ].map((step) => {
                  const isDone = activeStepNumber > step.num;
                  const isCurrent = activeStepNumber === step.num;
                  return (
                    <li
                      key={step.num}
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`rounded-[12px] border px-3 py-2.5 text-center text-xs font-bold transition-colors ${
                        isCurrent
                          ? 'bg-[#0019a7] text-white border-[#0019a7] tl-shadow-sm'
                          : isDone
                            ? 'bg-[#ecfdf5] text-[#059669] border-[#059669]/30'
                            : 'bg-white text-[#6b7194] border-[#e4e7f2]'
                      }`}
                    >
                      {step.label}
                    </li>
                  );
                })}
              </ol>
            </nav>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Status & Verification Column */}
            <div
              className={`${
                userMode === 'update' ? 'lg:col-span-5' : 'lg:col-span-12 max-w-xl mx-auto w-full'
              } rounded-[18px] bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-8 space-y-6`}
            >
              <div className="text-center space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-[#eef0fa] text-[#0019a7] flex items-center justify-center mx-auto">
                  <span className="material-symbols-outlined text-2xl">pin_drop</span>
                </div>
                <h2 className="text-xl font-black text-[#0e1430] tracking-tight">
                  {isTokenMode ? copy.tokenModeTitle : copy.otpModeTitle}
                </h2>
                {effectiveTracking && (
                  <div dir="ltr" className="tl-ltr font-mono font-bold text-[#0019a7] text-sm">
                    {effectiveTracking}
                  </div>
                )}
                {shipment?.recipientName && (
                  <div className="text-xs font-semibold text-[#6b7194]">
                    {copy.recipient} <strong className="text-[#0e1430]">{shipment.recipientName}</strong>
                  </div>
                )}
              </div>

              {isTokenMode && (
                <div className="p-3.5 bg-[#eef0fa] rounded-xl border border-[#0019a7]/15 text-xs text-[#0e1430] leading-relaxed text-center">
                  <div className="font-bold text-[#0019a7] mb-0.5">{copy.whatsappVerifiedLink}</div>
                  {copy.whatsappVerifiedDesc}
                </div>
              )}

              {shipment?.history && shipment.history.length > 0 && (
                <div className="pt-2">
                  <TrackingTimeline history={shipment.history} currentStatus={shipment.status} />
                </div>
              )}

              {userMode === 'view' && (
                <div className="pt-4 border-t border-[#e4e7f2] space-y-4">
                  <p className="text-xs text-[#6b7194] text-center leading-relaxed">{copy.privacyDesc}</p>

                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-[#dc2626]/25 bg-[#fef2f2] text-[#dc2626] text-xs font-semibold py-2.5 px-3"
                    >
                      <span className="material-symbols-outlined text-base shrink-0">error</span>
                      <span>{error}</span>
                    </div>
                  )}

                  {otpStep === 'initial' && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSendOtp();
                      }}
                      className="space-y-4"
                    >
                      {!hasReceiverPhone ? (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-xl border border-[#d97706]/30 bg-[#fffbeb] text-[#92400e] text-xs font-semibold py-2.5 px-3"
                        >
                          <span className="material-symbols-outlined text-base shrink-0 text-[#d97706]">warning</span>
                          <span>{copy.missingReceiverPhone}</span>
                        </div>
                      ) : (
                        <>
                          <div className="p-3 rounded-xl bg-[#f5f6fb] border border-[#e4e7f2] text-xs text-[#0e1430] text-center">
                            {maskedPhoneDisplay ? (
                              <>
                                {copy.phoneHintPrefix}{' '}
                                <strong dir="ltr" className="tl-ltr font-mono text-[#0019a7]">
                                  {maskedPhoneDisplay}
                                </strong>
                              </>
                            ) : (
                              copy.phoneHintGeneric
                            )}
                          </div>

                          <div>
                            <label htmlFor="receiver-phone-input" className={LABEL_CLASS}>
                              {copy.phoneLabel}
                            </label>
                            <input
                              id="receiver-phone-input"
                              type="tel"
                              dir="ltr"
                              autoComplete="tel"
                              value={phoneInput}
                              onChange={(e) => {
                                setPhoneInput(e.target.value);
                                if (error) setError(null);
                              }}
                              placeholder={`${dialCodeHint} XXXX XXXX`}
                              className={`${INPUT_CLASS} font-mono font-semibold`}
                            />
                          </div>
                        </>
                      )}

                      <button
                        type="submit"
                        disabled={sendingOtp || !hasReceiverPhone}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-3 text-sm font-bold text-white transition-colors hover:bg-[#00136f] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {sendingOtp ? (
                          <>
                            <span
                              className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
                              aria-hidden="true"
                            />
                            <span>{copy.sendingOtp}</span>
                          </>
                        ) : (
                          <>
                            <span className="material-symbols-outlined text-lg">chat</span>
                            <span>{copy.sendOtpBtn}</span>
                          </>
                        )}
                      </button>
                    </form>
                  )}

                  {otpStep === 'sent' && (
                    <div className="p-4 rounded-xl bg-[#f5f6fb] border border-[#e4e7f2] space-y-3">
                      <div className="text-xs font-bold text-[#0e1430]">
                        {maskedSentPhone ? (
                          <span>
                            {copy.otpSentTo}{' '}
                            <span dir="ltr" className="tl-ltr font-mono text-[#0019a7]">
                              {maskedSentPhone}
                            </span>
                          </span>
                        ) : (
                          otpMessage || copy.otpPromptFallback
                        )}
                      </div>

                      {devOtpHint && (
                        <div className="inline-flex items-center gap-1 rounded-full bg-[#ecfdf5] border border-[#059669]/25 px-3 py-1 font-bold text-xs text-[#059669]">
                          {copy.devHintPrefix} {devOtpHint}
                        </div>
                      )}

                      <div>
                        <label htmlFor="receiver-otp-input" className="sr-only">
                          {copy.otpLabel}
                        </label>
                        <input
                          id="receiver-otp-input"
                          type="text"
                          inputMode="numeric"
                          dir="ltr"
                          maxLength={6}
                          value={otpInput}
                          onChange={(e) => {
                            setOtpInput(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder={copy.otpPlaceholder}
                          className={`${INPUT_CLASS} text-center font-mono font-black text-lg tracking-widest`}
                        />
                      </div>

                      <button
                        type="button"
                        onClick={handleVerifyOtp}
                        disabled={verifyingOtp || otpInput.length < 6}
                        className="inline-flex w-full items-center justify-center rounded-[10px] bg-[#0019a7] px-5 py-3 text-xs font-bold text-white transition-colors hover:bg-[#00136f] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {verifyingOtp ? copy.verifyingOtp : copy.verifyOtpBtn}
                      </button>

                      <button
                        type="button"
                        onClick={handleChangePhone}
                        className="inline-flex w-full items-center justify-center rounded-[10px] px-3 py-2 text-xs font-bold text-[#6b7194] transition-colors hover:bg-[#eef0fa] hover:text-[#0019a7]"
                      >
                        {copy.changePhoneBtn}
                      </button>
                    </div>
                  )}

                  {otpStep === 'verified' && (
                    <button
                      type="button"
                      onClick={() => setUserMode('update')}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-[10px] bg-[#059669] px-5 py-3 text-xs font-bold text-white transition-colors hover:bg-[#047857]"
                    >
                      <span className="material-symbols-outlined text-base">check_circle</span>
                      <span>{copy.otpVerifiedProceed}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Location Update Form Column */}
            {userMode === 'update' && (
              <div className="lg:col-span-7 rounded-[18px] bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-8 space-y-6">
                <div>
                  <h3 className="text-xl font-black text-[#0e1430] tracking-tight">{copy.updateHeading}</h3>
                  <p className="text-xs text-[#6b7194] mt-0.5">{copy.updateSubheading}</p>
                </div>

                {/* Google Address Auto-suggest */}
                <div>
                  <label className={LABEL_CLASS}>{copy.searchPlaceLabel}</label>
                  <GoogleAddressInput
                    label={copy.searchPlacePlaceholder}
                    onChange={handleAddressSelect}
                  />
                </div>

                {/* Map Location Picker */}
                <div className="rounded-[14px] overflow-hidden border border-[#e4e7f2]">
                  <LocationPicker
                    initialLocation={
                      addressData?.coordinates
                        ? { lat: addressData.coordinates[1], lng: addressData.coordinates[0] }
                        : shipment?.currentLocation || shipment?.destination
                    }
                    onLocationChange={handleLocationPickerChange}
                  />
                </div>

                {/* Address Fields Form */}
                <div className="space-y-4 pt-4 border-t border-[#e4e7f2]">
                  <div>
                    <label className={LABEL_CLASS}>{copy.streetLabel}</label>
                    <input
                      type="text"
                      value={addressData.streetLines?.[0] || ''}
                      onChange={(e) =>
                        handleFieldChange('streetLines', [e.target.value, addressData.streetLines?.[1] || ''])
                      }
                      placeholder={copy.streetPlaceholder}
                      className={INPUT_CLASS}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={LABEL_CLASS}>{copy.unitLabel}</label>
                      <input
                        type="text"
                        value={addressData.unitNumber || ''}
                        onChange={(e) => handleFieldChange('unitNumber', e.target.value)}
                        placeholder={copy.unitPlaceholder}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLASS}>{copy.buildingLabel}</label>
                      <input
                        type="text"
                        value={addressData.buildingName || ''}
                        onChange={(e) => handleFieldChange('buildingName', e.target.value)}
                        placeholder={copy.buildingPlaceholder}
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={LABEL_CLASS}>{copy.cityLabel}</label>
                      <input
                        type="text"
                        value={addressData.city || ''}
                        onChange={(e) => handleFieldChange('city', e.target.value)}
                        placeholder={copy.cityPlaceholder}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLASS}>{copy.governorateLabel}</label>
                      <input
                        type="text"
                        value={addressData.state || ''}
                        onChange={(e) => handleFieldChange('state', e.target.value)}
                        placeholder={copy.governoratePlaceholder}
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className={LABEL_CLASS}>{copy.postalCodeLabel}</label>
                      <input
                        type="text"
                        dir="ltr"
                        value={addressData.postalCode || ''}
                        onChange={(e) => handleFieldChange('postalCode', e.target.value)}
                        placeholder={copy.postalCodePlaceholder}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLASS}>{copy.countryLabel}</label>
                      <select
                        value={addressData.countryCode || 'KW'}
                        onChange={(e) => handleFieldChange('countryCode', e.target.value)}
                        className={INPUT_CLASS}
                      >
                        {countries.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.flag} {isRTL ? c.nameAr : c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className={LABEL_CLASS}>{copy.notesLabel}</label>
                    <input
                      type="text"
                      value={addressData.landmark || addressData.deliveryNotes || ''}
                      onChange={(e) => handleFieldChange('landmark', e.target.value)}
                      placeholder={copy.notesPlaceholder}
                      className={INPUT_CLASS}
                    />
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-[#dc2626]/25 bg-[#fef2f2] text-[#dc2626] text-xs font-semibold py-2.5 px-3"
                    >
                      <span className="material-symbols-outlined text-base shrink-0">error</span>
                      <span>{error}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-3 pt-2">
                    {!isTokenMode && (
                      <button
                        type="button"
                        onClick={() => setUserMode('view')}
                        className="flex-1 rounded-[10px] border border-[#e4e7f2] bg-white px-4 py-3 text-xs font-bold text-[#6b7194] transition-colors hover:bg-[#eef0fa] hover:text-[#0019a7]"
                      >
                        {copy.cancel}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={updating}
                      onClick={handleSubmit}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-[10px] bg-[#0019a7] px-5 py-3 text-xs font-bold text-white transition-colors hover:bg-[#00136f] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {updating ? (
                        <>
                          <span
                            className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
                            aria-hidden="true"
                          />
                          <span>{copy.confirming}</span>
                        </>
                      ) : (
                        <>
                          <span className="material-symbols-outlined text-base">save</span>
                          <span>{copy.confirmLocation}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </PublicTrackingShell>
  );
};

export default PublicLocationPage;
