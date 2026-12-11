import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import { PUBLIC_TRACKING_COPY } from './public-tracking/copy';
import PublicTrackingShell from './public-tracking/PublicTrackingShell';
import './public-tracking/publicTracking.css';

const TERMS_COPY = {
  en: {
    pageTitle: 'Commercial Terms of Carriage & Service | Target Logistics',
    badge: 'Commercial Carriage Terms',
    title: 'Commercial Terms of Carriage & Service',
    subtitle: 'Last Updated: February 2026 • Target Logistics Global Express W.L.L.',
    otherDocLabel: 'View Privacy Policy',
    sections: [
      {
        heading: '1. Agreement of Carriage',
        body: 'By booking a shipment, generating an Air Waybill (AWB), or accessing the Target Logistics Global platform, the shipper ("Consignor") accepts these Terms and Conditions on behalf of themselves and the receiver ("Consignee"). All airfreight carriage is subject to the Warsaw and Montreal Conventions where applicable.',
      },
      {
        heading: '2. Volumetric Weight & Discrepancy Audits',
        formulaPrefix:
          'Chargeable weight is calculated based on the greater of actual gross dead weight or volumetric weight (using the standard IATA divisor: ',
        formulaCode: 'L x W x H (cm) / 5000',
        formulaSuffix:
          '). In the event of a certified scale discrepancy exceeding 0.05 kg identified during warehouse scan-in, Target Logistics reserves the right to re-rate the consignment based on certified dimensions.',
      },
      {
        heading: '3. Dangerous Goods & Prohibited Cargo',
        body: 'Shippers booking IATA Dangerous Goods (DGR), including lithium-ion batteries, perfumes, chemicals, and pressurized gases, must declare UN classification codes and supply authentic Material Safety Data Sheets (MSDS). Failure to declare hazardous cargo may result in immediate customs seizure and statutory penalties.',
      },
      {
        heading: '4. Cash on Delivery (COD) & Settlement Ledgers',
        body: 'COD collections executed by courier drivers in Kuwait are vaulted and reconciled within 48 hours. B2B corporate client settlements are disbursed in accordance with agreed credit terms and billing schedules.',
      },
      {
        heading: '5. Governing Law & Dispute Resolution',
        body: 'These terms are governed exclusively by the commercial and civil laws of the State of Kuwait. Any disputes arising hereunder shall be submitted to the exclusive jurisdiction of the Commercial Courts of Kuwait.',
      },
    ],
  },
  ar: {
    pageTitle: 'الشروط التجارية للنقل والخدمة | الهدف المتحد التجارية',
    badge: 'شروط النقل التجارية',
    title: 'الشروط التجارية للنقل والخدمة',
    subtitle: 'آخر تحديث: فبراير 2026 • شركة الهدف المتحد التجارية للشحن الدولي السريع ذ.م.م.',
    otherDocLabel: 'عرض سياسة الخصوصية',
    sections: [
      {
        heading: '1. اتفاقية النقل',
        body: 'عند حجز شحنة أو إصدار بوليصة شحن جوي (AWB) أو استخدام منصة الهدف المتحد العالمية، يوافق الشاحن ("المرسل") على هذه الشروط والأحكام نيابةً عن نفسه وعن المستلم ("المرسل إليه"). تخضع جميع عمليات الشحن الجوي لاتفاقيتي وارسو ومونتريال حيثما ينطبق ذلك.',
      },
      {
        heading: '2. الوزن الحجمي وتدقيق الفروقات',
        formulaPrefix:
          'يُحتسب الوزن القابل للفوترة بناءً على الأكبر بين الوزن الفعلي الإجمالي أو الوزن الحجمي (باستخدام معادلة IATA القياسية: ',
        formulaCode: 'L x W x H (cm) / 5000',
        formulaSuffix:
          '). وفي حال وجود فرق في الميزان المعتمد يتجاوز 0.05 كجم أثناء الفحص في المستودع، تحتفظ تارجت للخدمات اللوجستية بحق إعادة تسعير الشحنة استناداً إلى الأبعاد المعتمدة.',
      },
      {
        heading: '3. البضائع الخطرة والشحنات المحظورة',
        body: 'يجب على الشاحنين عند حجز البضائع الخطرة (IATA DGR) — بما في ذلك بطاريات الليثيوم والعطور والمواد الكيميائية والغازات المضغوطة — الإفصاح عن رموز تصنيف الأمم المتحدة (UN) وتقديم صحائف بيانات السلامة الأصلية (MSDS). قد يؤدي عدم الإفصاح عن المواد الخطرة إلى المصادرة الجمركية الفورية والغرامات القانونية.',
      },
      {
        heading: '4. التحصيل عند الاستلام (COD) وسجلات التسوية',
        body: 'تُودع مبالغ التحصيل عند الاستلام (COD) المحصلة عبر المناديب في الكويت وتُسوّى خلال 48 ساعة. وتُصرف تسويات حسابات الشركات وفق شروط الائتمان وجداول الفوترة المتفق عليها.',
      },
      {
        heading: '5. القانون الحاكم وفض المنازعات',
        body: 'تخضع هذه الشروط حصرياً للقوانين التجارية والمدنية في دولة الكويت. ويُحال أي نزاع ينشأ بموجبها إلى الاختصاص القضائي الحصري للمحاكم التجارية في دولة الكويت.',
      },
    ],
  },
};

export const TermsPage = () => {
  const { lang, toggleLanguage } = useLanguage();
  const activeLang = lang === 'ar' ? 'ar' : 'en';
  const isRTL = activeLang === 'ar';
  const copy = TERMS_COPY[activeLang];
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
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6" />
                <path d="M16 13H8M16 17H8M10 9H8" />
              </svg>
              <span>{copy.badge}</span>
            </span>

            <Link
              to="/privacy"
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
          <article className="rounded-2xl bg-white border border-[#e4e7f2] tl-shadow-md p-6 sm:p-10 space-y-6 text-sm text-[#6b7194] leading-relaxed">
            {copy.sections.map((section, idx) => (
              <section
                key={section.heading}
                className={`space-y-2.5 ${idx > 0 ? 'border-t border-[#e4e7f2] pt-6' : ''}`}
              >
                <h2 className="text-base font-black text-[#0e1430] tracking-tight">
                  {section.heading}
                </h2>
                {section.formulaCode ? (
                  <p>
                    {section.formulaPrefix}
                    <code className="tl-ltr inline-block rounded-md border border-[#e4e7f2] bg-[#f5f6fb] px-1.5 py-0.5 font-mono text-xs font-bold text-[#0019a7]">
                      {section.formulaCode}
                    </code>
                    {section.formulaSuffix}
                  </p>
                ) : (
                  <p>{section.body}</p>
                )}
              </section>
            ))}
          </article>
        </div>
      </div>
    </PublicTrackingShell>
  );
};

export default TermsPage;
