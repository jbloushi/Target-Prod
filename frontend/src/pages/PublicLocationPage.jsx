import React, { useState, useEffect, useContext } from 'react';
import { useParams, Link } from 'react-router-dom';
import GoogleAddressInput from '../components/GoogleAddressInput';
import LocationPicker from '../components/LocationPicker';
import TrackingTimeline from '../components/TrackingTimeline';
import { getApiBaseUrl } from '../utils/env';
import LanguageContext from '../context/LanguageContext';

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

const normalizeDigits = (input) =>
  String(input || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));

const LOCATION_COPY = {
  en: {
    loading: 'Loading GPS dispatch location...',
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
    otpModeTitle: 'Receiver GPS Confirmation',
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
    loading: 'جاري تحميل بيانات موقع التوصيل...',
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
    otpModeTitle: 'تأكيد موقع المستلم عبر GPS',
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

export const PublicLocationPage = () => {
  const { token: routeToken, trackingNumber: routeTrackingNumber } = useParams();
  const token = routeToken || (typeof window !== 'undefined' ? window.location.hash.slice(1) : '');
  const isTokenMode = Boolean(token);

  const langCtx = useContext(LanguageContext);
  const lang = langCtx?.lang === 'ar' ? 'ar' : 'en';
  const isRTL = lang === 'ar';
  const copy = LOCATION_COPY[lang];
  const toggleLanguage = langCtx?.toggleLanguage;

  const [shipment, setShipment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isExpired, setIsExpired] = useState(false);

  const [updating, setUpdating] = useState(false);
  const [success, setSuccess] = useState(false);
  const [userMode, setUserMode] = useState(isTokenMode ? 'update' : 'view'); // 'view' | 'update'

  const [addressData, setAddressData] = useState({
    formattedAddress: '',
    streetLines: ['', ''],
    city: '',
    state: '',
    postalCode: '',
    countryCode: 'KW',
    country: 'Kuwait',
    unitNumber: '',
    buildingName: '',
    landmark: '',
    deliveryNotes: '',
    coordinates: null,
  });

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

  useEffect(() => {
    if (routeToken && typeof window !== 'undefined') {
      window.history.replaceState(null, '', `/location#${encodeURIComponent(routeToken)}`);
    }
    let isMounted = true;
    const loadData = async () => {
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
              setError(LOCATION_COPY[lang].errors.expired);
            }
            return;
          }

          const data = await response.json();
          if (!response.ok || !data.success) {
            if (isMounted) {
              setError(resolveApiError(data, LOCATION_COPY[lang].errors.loadFailed, lang, LOCATION_COPY[lang]));
            }
            return;
          }

          if (isMounted) {
            const dest = data.currentDestination || data.destination || data.data?.currentDestination || data.data?.destination || {};
            const trackNo = data.trackingNumber || data.data?.trackingNumber || '';
            const recName = data.recipientName || data.data?.recipientName || dest.contactPerson || '';

            setShipment({
              trackingNumber: trackNo,
              recipientName: recName,
              status: data.status || data.data?.status || 'out_for_delivery',
              destination: dest,
              history: data.history || data.data?.history || [],
            });

            // Pre-populate addressData with existing destination
            const initialCoords =
              dest.latitude !== undefined && dest.longitude !== undefined
                ? [Number(dest.longitude), Number(dest.latitude)]
                : Array.isArray(dest.coordinates)
                  ? dest.coordinates
                  : null;

            setAddressData({
              formattedAddress: dest.formattedAddress || dest.address || '',
              streetLines: dest.streetLines || [dest.formattedAddress || '', ''],
              city: dest.city || '',
              state: dest.state || '',
              postalCode: dest.postalCode || '',
              countryCode: dest.countryCode || 'KW',
              country: dest.country || 'Kuwait',
              unitNumber: dest.unitNumber || '',
              buildingName: dest.buildingName || '',
              landmark: dest.landmark || '',
              deliveryNotes: dest.deliveryNotes || '',
              coordinates: initialCoords,
            });

            // Authenticated by token: proceed straight to map pin interface
            setOtpStep('verified');
            setUserMode('update');
          }
        } else if (routeTrackingNumber) {
          // Pre-OTP + OTP access
          const response = await fetch(`${API_URL}/public/shipments/${encodeURIComponent(routeTrackingNumber)}`);
          const data = await response.json();

          if (isMounted) {
            if (response.ok && data.success) {
              setShipment(data.data);
            } else {
              setError(resolveApiError(data, LOCATION_COPY[lang].errors.consignmentFailed, lang, LOCATION_COPY[lang]));
            }
          }
        }
      } catch (err) {
        if (isMounted) {
          setError(LOCATION_COPY[lang].errors.network);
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
    if (!newData.coordinates && newData.latitude) {
      newData.coordinates = [newData.longitude, newData.latitude];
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
    setAddressData((prev) => ({ ...prev, [field]: value }));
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
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }
      if (response.ok && data.success) {
        setOtpStep('sent');
        setOtpMessage(data.message || '');
        setMaskedSentPhone(data.maskedPhone || maskedPhoneDisplay || '');
        if (data.devOtp) setDevOtpHint(data.devOtp);
      } else {
        setError(resolveApiError(data, copy.errors.sendOtpFailed, lang, copy));
      }
    } catch (err) {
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
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }
      if (response.ok && data.success) {
        setOtpStep('verified');
        setOtpToken(data.otpToken);
        setUserMode('update');
      } else {
        setError(resolveApiError(data, copy.errors.verifyOtpFailed, lang, copy));
      }
    } catch (err) {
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
    try {
      if (isTokenMode) {
        // Direct token submission
        let response = await fetch(`${API_URL}/public/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Location-Token': token },
          body: JSON.stringify({
            coordinates: addressData.coordinates,
            latitude: addressData.coordinates ? addressData.coordinates[1] : undefined,
            longitude: addressData.coordinates ? addressData.coordinates[0] : undefined,
            formattedAddress: addressData.formattedAddress,
            address: addressData.formattedAddress,
            streetLines: addressData.streetLines,
            city: addressData.city,
            state: addressData.state,
            postalCode: addressData.postalCode,
            countryCode: addressData.countryCode,
            country: addressData.country,
            unitNumber: addressData.unitNumber,
            buildingName: addressData.buildingName,
            landmark: addressData.landmark,
            deliveryNotes: addressData.deliveryNotes,
            notes: addressData.deliveryNotes || addressData.landmark,
          }),
        });

        if (response.status === 404) {
          // Fallback to route alias if proxy strips /api/public
          response = await fetch(`${API_URL}/public/shipments/location`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Location-Token': token },
            body: JSON.stringify({
              coordinates: addressData.coordinates,
              latitude: addressData.coordinates ? addressData.coordinates[1] : undefined,
              longitude: addressData.coordinates ? addressData.coordinates[0] : undefined,
              formattedAddress: addressData.formattedAddress,
              address: addressData.formattedAddress,
              streetLines: addressData.streetLines,
              city: addressData.city,
              state: addressData.state,
              postalCode: addressData.postalCode,
              countryCode: addressData.countryCode,
              country: addressData.country,
              unitNumber: addressData.unitNumber,
              buildingName: addressData.buildingName,
              landmark: addressData.landmark,
              deliveryNotes: addressData.deliveryNotes,
              notes: addressData.deliveryNotes || addressData.landmark,
            }),
          });
        }

        if (response.status === 410) {
          setIsExpired(true);
          setError(copy.errors.expired);
          return;
        }

        const data = await response.json();
        if (response.ok && data.success) {
          setSuccess(true);
        } else {
          setError(resolveApiError(data, copy.errors.submitPinFailed, lang, copy));
        }
      } else {
        // OTP protected flow
        const response = await fetch(
          `${API_URL}/public/shipments/${encodeURIComponent(effectiveTracking)}/location`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              coordinates: addressData.coordinates,
              address: addressData.formattedAddress,
              streetLines: addressData.streetLines,
              city: addressData.city,
              state: addressData.state,
              postalCode: addressData.postalCode,
              countryCode: addressData.countryCode,
              country: addressData.country,
              unitNumber: addressData.unitNumber,
              buildingName: addressData.buildingName,
              landmark: addressData.landmark,
              deliveryNotes: addressData.deliveryNotes,
              otpToken,
            }),
          }
        );
        const data = await response.json();
        if (response.ok && data.success) {
          setSuccess(true);
        } else {
          setError(resolveApiError(data, copy.errors.updateFailed, lang, copy));
        }
      }
    } catch (err) {
      setError(copy.errors.submitNetwork);
    } finally {
      setUpdating(false);
    }
  };

  if (loading) {
    return (
      <div dir={isRTL ? 'rtl' : 'ltr'} className="min-h-screen bg-base-200/50 flex flex-col items-center justify-center gap-3">
        <span className="loading loading-ring loading-lg text-primary" />
        <p className="text-sm font-bold text-base-content/60">{copy.loading}</p>
      </div>
    );
  }

  if (isExpired) {
    return (
      <div dir={isRTL ? 'rtl' : 'ltr'} className="min-h-screen bg-base-200/50 bg-target-pattern flex flex-col font-sans">
        <header className="navbar bg-base-100 border-b border-base-200 px-6 py-3">
          <div className="flex-1">
            <Link to="/" className="flex items-center">
              <img src="/images/target-logo.png" alt="Target Logistics" className="h-8 w-auto object-contain dark:hidden" />
              <img src="/images/target-logo-white.png" alt="Target Logistics" className="h-8 w-auto object-contain hidden dark:block" />
            </Link>
          </div>
          {toggleLanguage && (
            <button type="button" onClick={toggleLanguage} className="btn btn-ghost btn-sm text-xs font-bold">
              {lang === 'ar' ? 'EN' : 'عربي'}
            </button>
          )}
        </header>

        <div className="flex-1 flex items-center justify-center p-4">
          <div className="card bg-base-100 border border-base-200 shadow-sm max-w-md w-full p-8 text-center space-y-4">
            <div className="w-16 h-16 rounded-full bg-warning/10 text-warning flex items-center justify-center mx-auto text-3xl">
              <span className="material-symbols-outlined text-4xl">schedule</span>
            </div>
            <h2 className="text-2xl font-black text-base-content">{copy.expiredTitle}</h2>
            <p className="text-xs sm:text-sm text-base-content/60 leading-relaxed">{copy.expiredDesc}</p>
            <div className="p-3 bg-base-200 rounded-xl text-xs text-base-content/70">{copy.expiredHelp}</div>
            <div className="pt-2 space-y-2">
              <a
                href="https://wa.me/96599112233?text=Hello%20Target%20Logistics%2C%20I%20need%20assistance%20with%20my%20delivery%20location"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary w-full font-bold text-xs gap-2 shadow-md shadow-primary/20"
              >
                <span className="material-symbols-outlined text-base">chat</span>
                {copy.contactWhatsapp}
              </a>
              <Link to="/track" className="btn btn-ghost btn-sm w-full font-bold text-xs text-base-content/60">
                {copy.trackConsignment}
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error && !shipment) {
    return (
      <div dir={isRTL ? 'rtl' : 'ltr'} className="min-h-screen bg-base-200/50 flex flex-col items-center justify-center p-4">
        <div className="card bg-base-100 border border-base-200 shadow-sm max-w-md w-full p-8 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-error/10 text-error flex items-center justify-center mx-auto text-2xl">
            <span className="material-symbols-outlined text-3xl">link_off</span>
          </div>
          <h2 className="text-xl font-black text-base-content">{copy.invalidTitle}</h2>
          <p className="text-xs text-base-content/60">{error}</p>
          <div className="pt-2">
            <Link to="/track" className="btn btn-primary btn-sm text-xs font-bold">
              {copy.returnTracking} {isRTL ? '←' : '→'}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (success) {
    return (
      <div dir={isRTL ? 'rtl' : 'ltr'} className="min-h-screen bg-base-200/50 bg-target-pattern flex flex-col font-sans">
        <header className="navbar bg-base-100 border-b border-base-200 px-6 py-3">
          <div className="flex-1">
            <Link to="/" className="flex items-center">
              <img src="/images/target-logo.png" alt="Target Logistics" className="h-8 w-auto object-contain dark:hidden" />
              <img src="/images/target-logo-white.png" alt="Target Logistics" className="h-8 w-auto object-contain hidden dark:block" />
            </Link>
          </div>
          {toggleLanguage && (
            <button type="button" onClick={toggleLanguage} className="btn btn-ghost btn-sm text-xs font-bold">
              {lang === 'ar' ? 'EN' : 'عربي'}
            </button>
          )}
        </header>

        <div className="flex-1 flex items-center justify-center p-4">
          <div className="card bg-base-100 border border-base-200 shadow-sm max-w-md w-full p-8 text-center space-y-5">
            <div className="w-16 h-16 rounded-full bg-success/10 text-success flex items-center justify-center mx-auto text-3xl">
              <span className="material-symbols-outlined text-4xl">check_circle</span>
            </div>
            <div>
              <h2 className="text-2xl font-black text-base-content">{copy.confirmedTitle}</h2>
              <p className="text-xs sm:text-sm text-base-content/60 mt-1">{copy.confirmedDesc}</p>
            </div>
            {effectiveTracking && (
              <div className="p-3 bg-base-200 rounded-xl font-mono text-xs text-base-content/70">
                {copy.waybill} <strong dir="ltr">{effectiveTracking}</strong>
              </div>
            )}
            {addressData.formattedAddress && (
              <div className="text-xs text-base-content/70 bg-base-200/50 p-3 rounded-xl text-start space-y-1">
                <div className="font-bold text-base-content/90 flex items-center gap-1">
                  <span className="material-symbols-outlined text-sm text-primary">pin_drop</span>
                  {copy.confirmedPin}
                </div>
                <div className="truncate">{addressData.formattedAddress}</div>
                {addressData.buildingName && (
                  <div className="text-base-content/50 text-[11px]">
                    {copy.building} {addressData.buildingName}{' '}
                    {addressData.unitNumber ? `(${copy.unit} ${addressData.unitNumber})` : ''}
                  </div>
                )}
              </div>
            )}
            <div className="pt-2">
              <Link
                to={effectiveTracking ? `/track/${effectiveTracking}` : '/track'}
                className="btn btn-primary w-full font-bold text-xs shadow-md shadow-primary/20"
              >
                {copy.viewLiveTracker} {isRTL ? '←' : '→'}
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const activeStepNumber = userMode === 'update' || otpStep === 'verified' ? 3 : otpStep === 'sent' ? 2 : 1;

  return (
    <div dir={isRTL ? 'rtl' : 'ltr'} className="min-h-screen bg-base-200/50 bg-target-pattern flex flex-col font-sans selection:bg-primary selection:text-white">
      {/* Top Header */}
      <header className="navbar bg-base-100 border-b border-base-200 px-4 sm:px-8 py-3 sticky top-0 z-40 shadow-sm">
        <div className="flex-1 flex items-center gap-3">
          <Link to={effectiveTracking ? `/track/${effectiveTracking}` : '/track'} className="flex items-center">
            <img src="/images/target-logo.png" alt="Target Logistics" className="h-8 w-auto object-contain dark:hidden" />
            <img src="/images/target-logo-white.png" alt="Target Logistics" className="h-8 w-auto object-contain hidden dark:block" />
          </Link>
        </div>
        <div className="flex-none flex items-center gap-2">
          {toggleLanguage && (
            <button
              type="button"
              onClick={toggleLanguage}
              className="btn btn-outline border-base-300 btn-sm text-xs font-bold"
              aria-label={lang === 'ar' ? 'Switch to English' : 'التبديل إلى العربية'}
            >
              {lang === 'ar' ? 'EN' : 'عربي'}
            </button>
          )}
          <Link
            to={effectiveTracking ? `/track/${effectiveTracking}` : '/track'}
            className="btn btn-ghost btn-sm text-xs font-bold text-base-content/70"
          >
            {isRTL ? '→' : '←'} {copy.backToConsignment}
          </Link>
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
        {!isTokenMode && (
          <nav aria-label="Verification steps" className="max-w-xl mx-auto w-full">
            <ol className="grid grid-cols-3 gap-2">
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
                    className={`rounded-xl border px-3 py-2 text-center text-xs font-bold transition-colors ${
                      isCurrent
                        ? 'bg-primary text-primary-content border-primary shadow-sm'
                        : isDone
                          ? 'bg-success/10 text-success border-success/30'
                          : 'bg-base-100 text-base-content/50 border-base-200'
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
            } card bg-base-100 border border-base-200 shadow-sm p-6 sm:p-8 space-y-6`}
          >
            <div className="text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto text-2xl">
                <span className="material-symbols-outlined text-2xl">pin_drop</span>
              </div>
              <h2 className="text-xl font-black text-base-content tracking-tight">
                {isTokenMode ? copy.tokenModeTitle : copy.otpModeTitle}
              </h2>
              {effectiveTracking && (
                <div dir="ltr" className="font-mono font-bold text-primary text-sm">
                  {effectiveTracking}
                </div>
              )}
              {shipment?.recipientName && (
                <div className="text-xs font-semibold text-base-content/70">
                  {copy.recipient} <strong>{shipment.recipientName}</strong>
                </div>
              )}
            </div>

            {isTokenMode && (
              <div className="p-3 bg-primary/5 rounded-xl border border-primary/20 text-xs text-base-content/70 leading-relaxed text-center">
                <div className="font-bold text-primary mb-0.5">{copy.whatsappVerifiedLink}</div>
                {copy.whatsappVerifiedDesc}
              </div>
            )}

            {shipment?.history && shipment.history.length > 0 && (
              <div className="pt-2">
                <TrackingTimeline history={shipment.history} currentStatus={shipment.status} />
              </div>
            )}

            {userMode === 'view' && (
              <div className="pt-4 border-t border-base-200 space-y-4">
                <p className="text-xs text-base-content/60 text-center leading-relaxed">{copy.privacyDesc}</p>

                {error && (
                  <div role="alert" className="alert alert-error text-xs py-2.5 px-3">
                    <span className="material-symbols-outlined text-base">error</span>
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
                      <div role="alert" className="alert alert-warning text-xs py-2.5 px-3">
                        <span className="material-symbols-outlined text-base">warning</span>
                        <span>{copy.missingReceiverPhone}</span>
                      </div>
                    ) : (
                      <>
                        <div className="p-3 rounded-xl bg-base-200/60 border border-base-200 text-xs text-base-content/80 text-center">
                          {maskedPhoneDisplay ? (
                            <>
                              {copy.phoneHintPrefix}{' '}
                              <strong dir="ltr" className="font-mono text-primary">
                                {maskedPhoneDisplay}
                              </strong>
                            </>
                          ) : (
                            copy.phoneHintGeneric
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="receiver-phone-input"
                            className="text-xs font-bold text-base-content/70 uppercase block"
                          >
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
                            className="input input-bordered w-full font-mono text-sm font-semibold focus:input-primary"
                          />
                        </div>
                      </>
                    )}

                    <button
                      type="submit"
                      disabled={sendingOtp || !hasReceiverPhone}
                      className="btn btn-primary w-full font-bold text-sm shadow-md shadow-primary/20 gap-2"
                    >
                      {sendingOtp ? (
                        <>
                          <span className="loading loading-spinner loading-xs" />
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
                  <div className="p-4 rounded-xl bg-base-200/50 border border-base-200 space-y-3">
                    <div className="text-xs font-bold text-base-content">
                      {maskedSentPhone ? (
                        <span>
                          {copy.otpSentTo}{' '}
                          <span dir="ltr" className="font-mono text-primary">
                            {maskedSentPhone}
                          </span>
                        </span>
                      ) : (
                        otpMessage || copy.otpPromptFallback
                      )}
                    </div>

                    {devOtpHint && (
                      <div className="badge badge-success badge-sm font-bold text-xs gap-1 py-2">
                        {copy.devHintPrefix} {devOtpHint}
                      </div>
                    )}

                    <div className="space-y-1">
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
                        className="input input-bordered w-full text-center font-mono font-black text-lg tracking-widest focus:input-primary"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={handleVerifyOtp}
                      disabled={verifyingOtp || otpInput.length < 6}
                      className="btn btn-primary w-full font-bold text-xs shadow-md shadow-primary/20"
                    >
                      {verifyingOtp ? copy.verifyingOtp : copy.verifyOtpBtn}
                    </button>

                    <button
                      type="button"
                      onClick={handleChangePhone}
                      className="btn btn-ghost btn-xs w-full font-bold text-base-content/70"
                    >
                      {copy.changePhoneBtn}
                    </button>
                  </div>
                )}

                {otpStep === 'verified' && (
                  <button
                    type="button"
                    onClick={() => setUserMode('update')}
                    className="btn btn-success w-full font-bold text-xs text-white shadow-md shadow-success/20 gap-2"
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
            <div className="lg:col-span-7 card bg-base-100 border border-base-200 shadow-sm p-6 sm:p-8 space-y-6">
              <div>
                <h3 className="text-xl font-black text-base-content tracking-tight">{copy.updateHeading}</h3>
                <p className="text-xs text-base-content/60 mt-0.5">{copy.updateSubheading}</p>
              </div>

              {/* Google Address Auto-suggest */}
              <div>
                <label className="text-xs font-bold text-base-content/70 uppercase tracking-wider block mb-1.5">
                  {copy.searchPlaceLabel}
                </label>
                <GoogleAddressInput
                  label={copy.searchPlacePlaceholder}
                  onChange={handleAddressSelect}
                />
              </div>

              {/* Map Location Picker */}
              <div className="rounded-xl overflow-hidden border border-base-200">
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
              <div className="space-y-4 pt-4 border-t border-base-200">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-base-content/70 uppercase">{copy.streetLabel}</label>
                  <input
                    type="text"
                    value={addressData.streetLines?.[0] || ''}
                    onChange={(e) => handleFieldChange('streetLines', [e.target.value, addressData.streetLines?.[1] || ''])}
                    placeholder={copy.streetPlaceholder}
                    className="input input-bordered w-full text-sm font-medium focus:input-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-base-content/70 uppercase">{copy.unitLabel}</label>
                    <input
                      type="text"
                      value={addressData.unitNumber || ''}
                      onChange={(e) => handleFieldChange('unitNumber', e.target.value)}
                      placeholder={copy.unitPlaceholder}
                      className="input input-bordered w-full text-sm font-medium focus:input-primary"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-base-content/70 uppercase">{copy.buildingLabel}</label>
                    <input
                      type="text"
                      value={addressData.buildingName || ''}
                      onChange={(e) => handleFieldChange('buildingName', e.target.value)}
                      placeholder={copy.buildingPlaceholder}
                      className="input input-bordered w-full text-sm font-medium focus:input-primary"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-base-content/70 uppercase">{copy.cityLabel}</label>
                    <input
                      type="text"
                      value={addressData.city || ''}
                      onChange={(e) => handleFieldChange('city', e.target.value)}
                      placeholder={copy.cityPlaceholder}
                      className="input input-bordered w-full text-sm font-medium focus:input-primary"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-base-content/70 uppercase">{copy.governorateLabel}</label>
                    <input
                      type="text"
                      value={addressData.state || ''}
                      onChange={(e) => handleFieldChange('state', e.target.value)}
                      placeholder={copy.governoratePlaceholder}
                      className="input input-bordered w-full text-sm font-medium focus:input-primary"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-base-content/70 uppercase">{copy.postalCodeLabel}</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={addressData.postalCode || ''}
                      onChange={(e) => handleFieldChange('postalCode', e.target.value)}
                      placeholder={copy.postalCodePlaceholder}
                      className="input input-bordered w-full text-sm font-medium focus:input-primary"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-base-content/70 uppercase">{copy.countryLabel}</label>
                    <select
                      value={addressData.countryCode || 'KW'}
                      onChange={(e) => handleFieldChange('countryCode', e.target.value)}
                      className="select select-bordered w-full text-sm font-medium focus:select-primary"
                    >
                      {countries.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.flag} {isRTL ? c.nameAr : c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-base-content/70 uppercase">{copy.notesLabel}</label>
                  <input
                    type="text"
                    value={addressData.landmark || addressData.deliveryNotes || ''}
                    onChange={(e) => handleFieldChange('landmark', e.target.value)}
                    placeholder={copy.notesPlaceholder}
                    className="input input-bordered w-full text-sm font-medium focus:input-primary"
                  />
                </div>

                {error && (
                  <div role="alert" className="alert alert-error text-xs py-2.5 px-3">
                    <span className="material-symbols-outlined text-base">error</span>
                    <span>{error}</span>
                  </div>
                )}

                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setUserMode('view')}
                    className="btn btn-ghost font-bold text-xs flex-1"
                  >
                    {copy.cancel}
                  </button>
                  <button
                    type="button"
                    disabled={updating}
                    onClick={handleSubmit}
                    className="btn btn-primary font-bold text-xs flex-1 shadow-md shadow-primary/20 gap-2"
                  >
                    {updating ? (
                      <>
                        <span className="loading loading-spinner loading-xs" />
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
      </main>
    </div>
  );
};

export default PublicLocationPage;
