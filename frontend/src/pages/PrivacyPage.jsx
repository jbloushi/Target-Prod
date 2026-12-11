import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { PUBLIC_TRACKING_COPY } from './public-tracking/copy';
import PublicTrackingShell from './public-tracking/PublicTrackingShell';
import './public-tracking/publicTracking.css';

const PRIVACY_COPY = {
  en: {
    pageTitle: 'Privacy Policy & Data Protection | Target Logistics',
    badge: 'Legal & Compliance',
    title: 'Privacy Policy & Data Protection',
    subtitle: 'Last Updated: February 2026 • State of Kuwait Regulatory Compliance',
    otherDocLabel: 'View Terms of Service',
    intro:
      'Target Logistics Global Express W.L.L. ("Target Logistics", "we", "us", or "our") operates the Target Logistics Global platform and mobile dispatch applications. This Privacy Policy informs corporate consignors, clients, and recipients of our policies regarding the collection, transmission, and protection of personal data and consignment telemetry.',
    sections: [
      {
        heading: '1. Information Collection & Telemetry',
        body: 'To process airway bills, execute certified tare weight checks, and facilitate digital customs clearances across Kuwait and GCC border ports, we collect the following data categories:',
        bullets: [
          {
            label: 'Shipper & Consignee Identifiers:',
            text: 'Legal entity, contact person, verified phone number, email address, physical delivery address, and Kuwait PACI identifier.',
          },
          {
            label: 'Consignment & Customs Data:',
            text: 'Commercial invoice line items, declared values, HS Codes, IATA Dangerous Goods (DGR) classifications, and certified tare weights.',
          },
          {
            label: 'Optical & Telemetry Records:',
            text: 'Barcode laser scan timestamps, driver GPS delivery stamps, and HTML5 digital Proof of Delivery signatures.',
          },
        ],
      },
      {
        heading: '2. Purpose & Use of Data',
        body: 'We process collected consignment data exclusively to:',
        bullets: [
          {
            text: 'Issue official carrier Air Waybills with DHL Express, LogesTechs GCC, and OTE.',
          },
          {
            text: 'Transmit mandatory border manifests to the Kuwait General Administration of Customs and regional GCC authorities.',
          },
          {
            text: 'Send automated dispatch notifications and tracking web links via official Meta WhatsApp Business Cloud APIs.',
          },
          {
            text: 'Reconcile Cash-on-Delivery (COD) ledgers and generate commercial VAT invoices.',
          },
        ],
      },
      {
        heading: '3. Data Security & Storage',
        body: 'All data in transit is encrypted using TLS 1.3 with 256-bit encryption. Rest-state records, webhook payload logs, and digital signature canvases are stored in encrypted databases complying with regional security standards.',
      },
      {
        heading: '4. Governing Jurisdiction',
        body: 'This policy and all data handling practices are governed by and construed in accordance with the laws of the State of Kuwait.',
      },
    ],
  },
  ar: {
    pageTitle: 'سياسة الخصوصية وحماية البيانات | الهدف المتحد التجارية',
    badge: 'الشؤون القانونية والامتثال',
    title: 'سياسة الخصوصية وحماية البيانات',
    subtitle: 'آخر تحديث: فبراير 2026 • الامتثال التنظيمي في دولة الكويت',
    otherDocLabel: 'عرض شروط الخدمة',
    intro:
      'تُشغّل شركة الهدف المتحد التجارية للشحن الدولي السريع ذ.م.م. ("تارجت للخدمات اللوجستية") منصة الهدف المتحد العالمية وتطبيقات التوصيل الميداني. تُطلع سياسة الخصوصية هذه المرسلين من الشركات والعملاء والمستلمين على سياساتنا المتعلقة بجمع ونقل وحماية البيانات الشخصية وبيانات تتبع الشحنات.',
    sections: [
      {
        heading: '1. جمع المعلومات وبيانات التتبع',
        body: 'لمعالجة بوالص الشحن الجوي، وإجراء فحوصات الوزن المعتمدة، وتسهيل التخليص الجمركي الرقمي عبر منافذ الكويت ودول مجلس التعاون الخليجي، نقوم بجمع فئات البيانات التالية:',
        bullets: [
          {
            label: 'معرّفات الشاحن والمستلم:',
            text: 'الكيان القانوني، اسم جهة الاتصال، رقم الهاتف الموثق، البريد الإلكتروني، عنوان التسليم الفعلي، والرقم الآلي للعنوان (PACI) في الكويت.',
          },
          {
            label: 'بيانات الشحنة والجمارك:',
            text: 'بنود الفاتورة التجارية، القيم المصرح بها، رموز النظام المنسق (HS Codes)، تصنيفات البضائع الخطرة (IATA DGR)، والأوزان المعتمدة.',
          },
          {
            label: 'سجلات المسح والتتبع:',
            text: 'الطوابع الزمنية لمسح الباركود، إحداثيات GPS للتسليم من المندوب، والتواقيع الرقمية لإثبات التسليم (POD).',
          },
        ],
      },
      {
        heading: '2. غرض استخدام البيانات',
        body: 'نعالج بيانات الشحنات المجموعة حصرياً للأغراض التالية:',
        bullets: [
          {
            text: 'إصدار بوالص الشحن الجوي الرسمية مع شركاء النقل مثل DHL Express وLogesTechs GCC وOTE.',
          },
          {
            text: 'إرسال قوائم الشحن الإلزامية إلى الإدارة العامة للجمارك الكويتية والسلطات الجمركية الخليجية.',
          },
          {
            text: 'إرسال إشعارات الشحن التلقائية وروابط التتبع عبر واجهات Meta WhatsApp Business Cloud الرسمية.',
          },
          {
            text: 'تسوية حسابات التحصيل عند الاستلام (COD) وإصدار الفواتير التجارية.',
          },
        ],
      },
      {
        heading: '3. أمن البيانات وتخزينها',
        body: 'تُشفّر جميع البيانات أثناء النقل باستخدام بروتوكول TLS 1.3 وتشفير 256-bit. كما تُحفظ السجلات وسجلات الإشعارات والتواقيع الرقمية في قواعد بيانات مشفرة متوافقة مع معايير الأمن الإقليمية.',
      },
      {
        heading: '4. الاختصاص القضائي',
        body: 'تخضع هذه السياسة وجميع ممارسات معالجة البيانات وتُفسّر وفقاً لقوانين دولة الكويت.',
      },
    ],
  },
};

export const PrivacyPage = () => {
  const { lang, toggleLanguage } = useLanguage();
  const activeLang = lang === 'ar' ? 'ar' : 'en';
  const isRTL = activeLang === 'ar';
  const copy = PRIVACY_COPY[activeLang];
  const shellCopy = PUBLIC_TRACKING_COPY[activeLang];

  useEffect(() => {
    document.title = copy.pageTitle;
  }, [copy.pageTitle]);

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
                className="w-4 h-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
              <span>{copy.badge}</span>
            </span>

            <Link
              to="/terms"
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-white/25 bg-white/10 px-3.5 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white hover:text-[#0019a7]"
            >
              <span>{copy.otherDocLabel}</span>
              <span aria-hidden="true">{isRTL ? '←' : '→'}</span>
            </Link>
          </div>

          <h1 className="tl-h1 mt-4 font-black text-white">{copy.title}</h1>
          <p className="mt-2.5 text-sm sm:text-base text-white/85">{copy.subtitle}</p>
        </div>
      </section>

      {/* Main Content Surface */}
      <div className="tl-doodle flex-1">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 -mt-10 pb-16 relative z-10">
          <article className="rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-10 space-y-7 text-sm text-[#6b7194] leading-relaxed">
            <p className="text-sm sm:text-base text-[#0e1430]/85 leading-relaxed">
              {copy.intro}
            </p>

            {copy.sections.map((section) => (
              <section key={section.heading} className="space-y-2.5 border-t border-[#e4e7f2] pt-6">
                <h2 className="text-base font-black text-[#0e1430] tracking-tight">
                  {section.heading}
                </h2>
                <p>{section.body}</p>
                {section.bullets && (
                  <ul className="list-disc ps-5 space-y-1.5 text-xs sm:text-sm">
                    {section.bullets.map((bullet, idx) => (
                      <li key={idx}>
                        {bullet.label && (
                          <strong className="text-[#0e1430]">{bullet.label} </strong>
                        )}
                        <span>{bullet.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </article>
        </div>
      </div>
    </PublicTrackingShell>
  );
};

export default PrivacyPage;
