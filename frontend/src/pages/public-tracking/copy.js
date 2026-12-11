export const DEMO_PRESETS = [
  {
    id: 'DGR-KW-DEMO-001',
    label: { en: 'DGR Express to London', ar: 'شحن سريع إلى لندن' },
    tag: { en: 'Dangerous Goods', ar: 'بضائع خطرة' }
  },
  {
    id: 'TRK-KW-TRANSIT-005',
    label: { en: 'GCC Air Transit', ar: 'شحن جوي خليجي' },
    tag: { en: 'In Transit', ar: 'قيد النقل' }
  },
  {
    id: 'TRK-KW-DELIVERED-007',
    label: { en: 'Bader Trading Kuwait', ar: 'بدر للتجارة الكويت' },
    tag: { en: 'Delivered + POD', ar: 'تم التسليم + إثبات' }
  }
];

export const PUBLIC_TRACKING_COPY = {
  en: {
    pageTitle: 'Track Your Shipment | Target Logistics',
    pageTitleWithCode: (code) => `Track ${code} | Target Logistics`,
    skipToContent: 'Skip to content',
    nav: {
      about: 'About',
      services: 'Services',
      incoming: 'Incoming',
      howItWorks: 'How it works',
      partners: 'Partners',
      contact: 'Contact',
      track: 'Track',
      login: 'Login',
      dashboard: 'Dashboard',
      switchLangLabel: 'عربي',
      switchLangSr: 'Switch to Arabic',
      menuLabel: 'Menu'
    },
    hero: {
      title: 'Track your shipment in real time',
      subtitle: 'Enter your Target Logistics waybill or carrier reference number to check customs clearance, flight checkpoints, and delivery status.',
      inputLabel: 'Tracking number',
      placeholder: 'Enter tracking number (e.g. TRK-38298485901)',
      clearLabel: 'Clear tracking number',
      submit: 'Track',
      searching: 'Searching...',
      examplesLabel: 'Examples:',
      emptyValidation: 'Please enter a valid tracking number.'
    },
    loading: {
      title: 'Retrieving live tracking updates',
      subtitle: 'Synchronizing carrier checkpoints and customs telemetry...'
    },
    error: {
      title: 'We could not find this shipment',
      defaultMessage: 'Shipment not found. Please verify the tracking number and try again.',
      hint: 'Double-check your waybill digits or reach our Kuwait support desk on WhatsApp.',
      tryAgain: 'Try again',
      whatsappSupport: 'Contact support'
    },
    result: {
      copy: 'Copy',
      copied: 'Copied',
      shareWhatsapp: 'WhatsApp',
      shareWhatsappTitle: 'Share tracking link on WhatsApp',
      shareMessage: (tn, url) => `Track your shipment #${tn} with Target Logistics: ${url}`,
      defaultCarrier: 'Target Network',
      lastActivity: 'Last activity',
      bookedAwaiting: 'Shipment booked. Awaiting initial collection scan.',
      tradeCorridor: 'Route',
      origin: 'Origin',
      destination: 'Destination',
      estimatedDelivery: 'Estimated delivery',
      notAvailable: 'Not available',
      progressAria: 'Shipment delivery progress',
      dhlReference: 'Carrier ref'
    },
    statusHeadlines: {
      draft: 'Shipment is being prepared',
      pending: 'Preparing shipment',
      pending_approval: 'Pending carrier approval',
      booked: 'Shipment booked',
      ready_for_pickup: 'Ready for pickup',
      picked_up: 'Picked up',
      received_at_hub: 'Arrived at hub',
      verified: 'Hub verified',
      in_transit: 'In transit',
      out_for_delivery: 'Out for delivery',
      delivered: 'Delivered',
      rto_in_transit: 'Returning to shipper',
      returned: 'Returned to shipper',
      exception: 'Attention needed on this shipment',
      cancelled: 'Shipment cancelled',
      fallback: 'Shipment in motion'
    },
    statusBadges: {
      draft: 'Draft',
      pending: 'Pending',
      pending_approval: 'Pending Approval',
      booked: 'Booked',
      ready_for_pickup: 'Ready for Pickup',
      picked_up: 'Picked Up',
      received_at_hub: 'At Hub',
      verified: 'Hub Verified',
      in_transit: 'In Transit',
      out_for_delivery: 'Out for Delivery',
      delivered: 'Delivered',
      rto_in_transit: 'Returning',
      returned: 'Returned',
      exception: 'Exception',
      cancelled: 'Cancelled'
    },
    progressSteps: {
      booked: 'Booked',
      picked_up: 'Picked up',
      in_transit: 'In transit',
      out_for_delivery: 'Out for delivery',
      delivered: 'Delivered'
    },
    callouts: {
      gpsTitle: 'Pin delivery GPS location',
      gpsDesc: 'Help our courier driver reach your exact Kuwait address faster.',
      gpsMeta: 'Kuwait PACI / Map pin',
      gpsCta: 'Open location pin',
      returnsTitle: 'Returns & paperwork',
      returnsDesc: 'Print your Air Waybill or initiate a self-service return request.',
      airWaybill: 'Air Waybill',
      checkReturn: 'Check return'
    },
    tabs: {
      details: 'Shipment dossier',
      timeline: 'Milestone timeline',
      events: 'Carrier telemetry'
    },
    dossier: {
      totalPieces: 'Total pieces',
      units: (n) => `${n} ${n === 1 ? 'piece' : 'pieces'}`,
      shipmentType: 'Shipment type',
      documentExpress: 'Document Express',
      airParcel: 'Standard Air Parcel',
      grossWeight: 'Total gross weight',
      chargeableWeight: 'Chargeable weight',
      calculatedAtHub: 'Calculated at hub',
      bookingDate: 'Booking date',
      paymentTerms: 'Payment terms',
      codLabel: 'Cash on delivery (COD)',
      codStatus: {
        pending: 'Pending collection',
        collected: 'Collected',
        remitted: 'Settled'
      },
      prepaidDefault: 'Prepaid airfreight',
      dgrTitle: 'IATA Dangerous Goods Declared',
      dgrDetail: (dgClass, unNumber, name) =>
        `Class ${dgClass} • ${unNumber} (${name}). Special handling rules in effect.`
    },
    timeline: {
      empty: 'No milestone events recorded yet. Updates will appear once scanned at the intake hub.',
      resolvedHold: 'Resolved hold',
      exceptionHold: 'Exception / Hold',
      carrierNetwork: 'Carrier Network',
      targetHub: 'Target Hub',
      podTitle: 'Proof of Delivery',
      podRecipient: 'Signed by',
      podRelationship: 'Relationship',
      podDriver: 'Delivered by',
      podSignatureAlt: 'Recipient digital signature'
    },
    telemetry: {
      empty: 'No telemetry logs available.',
      colTime: 'Time',
      colEvent: 'Event',
      colLocation: 'Location',
      colSource: 'Source',
      colOccurrences: 'Count'
    },
    capabilities: {
      heading: 'Built for Kuwait & global freight visibility',
      items: [
        {
          id: 'air',
          title: 'Air Cargo Radar',
          desc: 'Direct carrier telemetry across DHL, Aramex, FedEx, SMSA, and Middle East air corridors.'
        },
        {
          id: 'customs',
          title: 'GCC Customs Gateways',
          desc: 'Live milestones for import permits, customs inspection, and clearance releases.'
        },
        {
          id: 'whatsapp',
          title: 'WhatsApp Alerts',
          desc: 'Automated status notifications for out-for-delivery and completed drop-offs.'
        },
        {
          id: 'pod',
          title: 'Digital POD Signatures',
          desc: 'Verified recipient signatures and delivery confirmation attached to your timeline.'
        }
      ]
    },
    footer: {
      tagline: '#حطنا_على_يمناك',
      trackLink: 'Track Parcel',
      returnsLink: 'Self-Service Returns',
      privacyLink: 'Privacy Policy',
      termsLink: 'Terms of Service',
      whatsappSupport: 'WhatsApp Support',
      copyright: '© 2012–2026 Target Logistics Trading Co. – All rights reserved'
    }
  },
  ar: {
    pageTitle: 'تتبّع شحنتك | الهدف المتحد التجارية',
    pageTitleWithCode: (code) => `تتبّع ${code} | الهدف المتحد التجارية`,
    skipToContent: 'تخطَّ إلى المحتوى',
    nav: {
      about: 'من نحن',
      services: 'خدماتنا',
      incoming: 'الشحنات الواردة',
      howItWorks: 'كيف نعمل',
      partners: 'شركاؤنا',
      contact: 'تواصل معنا',
      track: 'تتبّع شحنة',
      login: 'تسجيل الدخول',
      dashboard: 'لوحة التحكم',
      switchLangLabel: 'EN',
      switchLangSr: 'التحويل إلى الإنجليزية',
      menuLabel: 'القائمة'
    },
    hero: {
      title: 'تتبّع شحنتك لحظة بلحظة',
      subtitle: 'أدخل رقم بوليصة الهدف المتحد أو رقم الشحنة لمتابعة التخليص الجمركي، محطات الرحلة، وموعد التسليم المتوقع.',
      inputLabel: 'رقم التتبع',
      placeholder: 'اكتب رقم التتبع هنا (مثال: TRK-38298485901)',
      clearLabel: 'مسح رقم التتبع',
      submit: 'تتبّع',
      searching: 'جاري البحث...',
      examplesLabel: 'أمثلة:',
      emptyValidation: 'الرجاء إدخال رقم تتبع صحيح.'
    },
    loading: {
      title: 'جاري جلب تحديثات الشحنة',
      subtitle: 'تتم مزامنة محطات الناقل والتخليص الجمركي الآن...'
    },
    error: {
      title: 'لم نتمكن من العثور على الشحنة',
      defaultMessage: 'لم يتم العثور على الشحنة. يرجى التحقق من رقم التتبع والمحاولة مرة أخرى.',
      hint: 'تأكد من صحة أرقام البوليصة أو تواصل مباشرة مع خدمة العملاء في الكويت عبر واتساب.',
      tryAgain: 'إعادة المحاولة',
      whatsappSupport: 'تواصل مع الدعم'
    },
    result: {
      copy: 'نسخ',
      copied: 'تم النسخ',
      shareWhatsapp: 'واتساب',
      shareWhatsappTitle: 'مشاركة رابط التتبع عبر واتساب',
      shareMessage: (tn, url) => `تتبّع شحنتك رقم #${tn} عبر الهدف المتحد للخدمات اللوجستية: ${url}`,
      defaultCarrier: 'شبكة تارجت',
      lastActivity: 'آخر تحديث',
      bookedAwaiting: 'تم حجز الشحنة وبانتظار المسح الأولي للاستلام.',
      tradeCorridor: 'المسار',
      origin: 'المصدر',
      destination: 'الوجهة',
      estimatedDelivery: 'التسليم المتوقع',
      notAvailable: 'غير متوفر',
      progressAria: 'مراحل توصيل الشحنة',
      dhlReference: 'مرجع الناقل'
    },
    statusHeadlines: {
      draft: 'جاري تجهيز الشحنة',
      pending: 'الشحنة قيد المراجعة',
      pending_approval: 'بانتظار اعتماد الناقل',
      booked: 'تم حجز الشحنة',
      ready_for_pickup: 'جاهزة للاستلام',
      picked_up: 'تم الاستلام من المصدر',
      received_at_hub: 'وصلت إلى مركز الفرز',
      verified: 'تم التحقق في المركز',
      in_transit: 'قيد النقل والشحن',
      out_for_delivery: 'خرجت للتوصيل مع المندوب',
      delivered: 'تم التسليم بنجاح',
      rto_in_transit: 'قيد الإرجاع للمرسل',
      returned: 'تم الإرجاع للمرسل',
      exception: 'الشحنة بحاجة إلى متابعة',
      cancelled: 'تم إلغاء الشحنة',
      fallback: 'الشحنة قيد الحركة'
    },
    statusBadges: {
      draft: 'مسودة',
      pending: 'قيد المراجعة',
      pending_approval: 'بانتظار الاعتماد',
      booked: 'محجوزة',
      ready_for_pickup: 'جاهزة للاستلام',
      picked_up: 'تم الاستلام',
      received_at_hub: 'في المركز',
      verified: 'موثقة بالمركز',
      in_transit: 'قيد النقل',
      out_for_delivery: 'خرجت للتوصيل',
      delivered: 'تم التسليم',
      rto_in_transit: 'قيد الإرجاع',
      returned: 'مرتجعة',
      exception: 'استثناء / تعليق',
      cancelled: 'ملغاة'
    },
    progressSteps: {
      booked: 'تم الحجز',
      picked_up: 'تم الاستلام',
      in_transit: 'قيد النقل',
      out_for_delivery: 'مع المندوب',
      delivered: 'تم التسليم'
    },
    callouts: {
      gpsTitle: 'تحديد موقع التسليم (GPS)',
      gpsDesc: 'ساعد المندوب في الوصول إلى عنوانك بدقة داخل الكويت.',
      gpsMeta: 'الرقم الآلي PACI / الخريطة',
      gpsCta: 'تحديد الموقع',
      returnsTitle: 'المرتجعات وبوليصة الشحن',
      returnsDesc: 'اطبع بوليصة الشحن الجوي أو ابدأ طلب إرجاع ذاتي بكل سهولة.',
      airWaybill: 'بوليصة الشحن',
      checkReturn: 'طلب إرجاع'
    },
    tabs: {
      details: 'بيانات الشحنة',
      timeline: 'الخط الزمني',
      events: 'سجل الناقل'
    },
    dossier: {
      totalPieces: 'عدد القطع',
      units: (n) => `${n} ${n === 1 ? 'قطعة' : 'قطع'}`,
      shipmentType: 'نوع الشحنة',
      documentExpress: 'مستندات سريعة',
      airParcel: 'طرد جوي قياسي',
      grossWeight: 'الوزن الإجمالي',
      chargeableWeight: 'الوزن الحجمي المحتسب',
      calculatedAtHub: 'يُحتسب في المركز',
      bookingDate: 'تاريخ الحجز',
      paymentTerms: 'شروط الدفع',
      codLabel: 'الدفع عند الاستلام (COD)',
      codStatus: {
        pending: 'بانتظار التحصيل',
        collected: 'تم التحصيل',
        remitted: 'تمت التسوية'
      },
      prepaidDefault: 'شحن مدفوع مسبقاً',
      dgrTitle: 'شحنة بضائع خطرة معتمدة (IATA)',
      dgrDetail: (dgClass, unNumber, name) =>
        `الفئة ${dgClass} • ${unNumber} (${name}). تطبق إجراءات المناولة الخاصة.`
    },
    timeline: {
      empty: 'لا توجد محطات مسجلة حتى الآن. ستظهر التحديثات فور مسح الشحنة في مركز الاستلام.',
      resolvedHold: 'تعليق تم حله',
      exceptionHold: 'استثناء / تعليق',
      carrierNetwork: 'شبكة الناقل',
      targetHub: 'مركز تارجت',
      podTitle: 'إثبات التسليم الرقمي',
      podRecipient: 'استلمها',
      podRelationship: 'صلة القرابة / الصفة',
      podDriver: 'المندوب',
      podSignatureAlt: 'التوقيع الرقمي للمستلم'
    },
    telemetry: {
      empty: 'لا توجد سجلات متاحة للناقل.',
      colTime: 'الوقت',
      colEvent: 'الحدث',
      colLocation: 'الموقع',
      colSource: 'المصدر',
      colOccurrences: 'التكرار'
    },
    capabilities: {
      heading: 'متابعة دقيقة من الكويت إلى العالم',
      items: [
        {
          id: 'air',
          title: 'رادار الشحن الجوي',
          desc: 'ربط مباشر مع DHL و Aramex و FedEx و SMSA وشبكات الشحن الجوي في الشرق الأوسط.'
        },
        {
          id: 'customs',
          title: 'التخليص الجمركي الخليجي',
          desc: 'تحديثات فورية لتصاريح الاستيراد، الفحص الجمركي، وإفراج الشحنات.'
        },
        {
          id: 'whatsapp',
          title: 'تنبيهات واتساب',
          desc: 'إشعارات تلقائية للمستلم عند خروج الشحنة للتوصيل وإتمام التسليم.'
        },
        {
          id: 'pod',
          title: 'إثبات التسليم الرقمي',
          desc: 'توقيع رقمي موثق للمستلم وتأكيد تسليم مرفق مباشرة في سجل الشحنة.'
        }
      ]
    },
    footer: {
      tagline: '#حطنا_على_يمناك',
      trackLink: 'تتبّع شحنة',
      returnsLink: 'بوابة المرتجعات',
      privacyLink: 'سياسة الخصوصية',
      termsLink: 'الشروط والأحكام',
      whatsappSupport: 'دعم واتساب',
      copyright: '© 2012–2026 الهدف المتحد التجارية – جميع الحقوق محفوظة'
    }
  }
};
