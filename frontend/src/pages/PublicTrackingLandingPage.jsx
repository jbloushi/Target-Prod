import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { useLanguage } from '../context/LanguageContext';
import { getApiBaseUrl } from '../utils/env';
import { getPublicStepIndex } from '../constants/statusConfig';
import PublicTrackingShell, { WhatsAppIcon } from './public-tracking/PublicTrackingShell';
import ShipmentResultView from './public-tracking/ShipmentResultView';
import { DEMO_PRESETS, PUBLIC_TRACKING_COPY } from './public-tracking/copy';
import {
  computeEffectiveStatus,
  mergeEvents,
  rawEventsForLog
} from './public-tracking/trackingHelpers';
import './public-tracking/publicTracking.css';

const API = getApiBaseUrl();
const WHATSAPP_SUPPORT_URL = 'https://wa.me/96569095959';

const CAPABILITY_ICONS = {
  air: (
    <svg viewBox="0 0 24 24" className="w-7 h-7 stroke-[#0019a7]" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4.5 20 18.5H4z" />
    </svg>
  ),
  customs: (
    <svg viewBox="0 0 24 24" className="w-7 h-7 stroke-[#0019a7]" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l8 3v6c0 4.5-3.2 8-8 9.5C7.2 20 4 16.5 4 12V6z" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </svg>
  ),
  whatsapp: (
    <svg viewBox="0 0 24 24" className="w-7 h-7 stroke-[#0019a7]" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  ),
  pod: (
    <svg viewBox="0 0 24 24" className="w-7 h-7 stroke-[#0019a7]" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  )
};

export const PublicTrackingLandingPage = () => {
  const { trackingNumber: paramTrackingNumber } = useParams();
  const [searchParams] = useSearchParams();
  const { lang, setLanguage, toggleLanguage } = useLanguage();
  const navigate = useNavigate();
  const fetchedRef = useRef(null);
  const initLangRef = useRef(false);

  const activeLang = lang === 'ar' ? 'ar' : 'en';
  const copy = PUBLIC_TRACKING_COPY[activeLang];

  const [searchInput, setSearchInput] = useState(paramTrackingNumber || '');
  const [validationError, setValidationError] = useState('');
  const [shipment, setShipment] = useState(null);
  const [activeTab, setActiveTab] = useState('details');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  // Honor ?lang=en|ar on initial load
  useEffect(() => {
    if (initLangRef.current) return;
    initLangRef.current = true;
    const queryLang = searchParams.get('lang');
    if ((queryLang === 'ar' || queryLang === 'en') && queryLang !== lang && setLanguage) {
      setLanguage(queryLang);
    }
  }, [lang, searchParams, setLanguage]);

  // Keep document title synchronized with tracking number & language
  useEffect(() => {
    const code = shipment?.trackingNumber || paramTrackingNumber;
    document.title = code ? copy.pageTitleWithCode(code) : copy.pageTitle;
  }, [copy, paramTrackingNumber, shipment?.trackingNumber]);

  const fetchShipment = useCallback(
    async (tn) => {
      const cleaned = String(tn || '').trim();
      if (!cleaned) return;

      setLoading(true);
      setError('');
      setValidationError('');

      try {
        const res = await axios.get(`${API}/public/shipments/${encodeURIComponent(cleaned)}`);
        if (res.data?.success && res.data?.data) {
          setShipment(res.data.data);
        } else {
          setShipment(null);
          setError(res.data?.error || PUBLIC_TRACKING_COPY[activeLang].error.defaultMessage);
        }
      } catch (err) {
        setShipment(null);
        setError(
          err.response?.data?.error || PUBLIC_TRACKING_COPY[activeLang].error.defaultMessage
        );
      } finally {
        setLoading(false);
      }
    },
    [activeLang]
  );

  useEffect(() => {
    if (paramTrackingNumber && paramTrackingNumber !== fetchedRef.current) {
      fetchedRef.current = paramTrackingNumber;
      setSearchInput(paramTrackingNumber);
      fetchShipment(paramTrackingNumber);
    } else if (!paramTrackingNumber && fetchedRef.current) {
      fetchedRef.current = null;
      setShipment(null);
      setError('');
    }
  }, [fetchShipment, paramTrackingNumber]);

  const events = useMemo(() => mergeEvents(shipment), [shipment]);
  const rawEvents = useMemo(() => rawEventsForLog(shipment), [shipment]);
  const timelineEvents = events.length > 0 ? events : rawEvents;
  const lastEvent = events[0] || timelineEvents[0];

  const effectiveStatus = useMemo(
    () => computeEffectiveStatus(shipment, timelineEvents, lastEvent),
    [shipment, timelineEvents, lastEvent]
  );

  const stepIndex = shipment ? getPublicStepIndex(effectiveStatus) : 0;

  const handleCopy = () => {
    if (!shipment?.trackingNumber) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(shipment.trackingNumber);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleShareWhatsApp = () => {
    if (!shipment?.trackingNumber) return;
    const url = window.location.origin
      ? `${window.location.origin}/track/${shipment.trackingNumber}`
      : `https://target-kw.com/track/${shipment.trackingNumber}`;
    const text = encodeURIComponent(copy.result.shareMessage(shipment.trackingNumber, url));
    window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener,noreferrer');
  };

  const handleSearch = (e) => {
    e.preventDefault();
    const nextTrackingNumber = searchInput.trim();
    if (!nextTrackingNumber) {
      setValidationError(copy.hero.emptyValidation);
      return;
    }

    setValidationError('');
    fetchedRef.current = nextTrackingNumber;
    navigate(`/track/${encodeURIComponent(nextTrackingNumber)}`);
    fetchShipment(nextTrackingNumber);
  };

  const handlePresetClick = (id) => {
    setSearchInput(id);
    setValidationError('');
    fetchedRef.current = id;
    navigate(`/track/${encodeURIComponent(id)}`);
    fetchShipment(id);
  };

  const handleRetry = () => {
    const target = searchInput.trim() || paramTrackingNumber;
    if (target) {
      fetchShipment(target);
    }
  };

  return (
    <PublicTrackingShell lang={activeLang} copy={copy} onToggleLanguage={toggleLanguage}>
      {/* Royal Blue Brand Hero Band */}
      <section
        className="tl-triangle-cluster overflow-hidden text-white"
        style={{ '--tl-cluster-size': '150px' }}
      >
        <div
          className="tl-hero-vignette absolute inset-0 -z-[1] pointer-events-none"
          aria-hidden="true"
        />
        <div className="mx-auto max-w-6xl px-4 pt-12 pb-20 sm:px-6 sm:pt-16 sm:pb-24">
          <div className="max-w-2xl">
            <h1 className="tl-display font-black text-white">{copy.hero.title}</h1>
            <p className="mt-3 text-sm sm:text-base text-white/85 leading-relaxed max-w-xl">
              {copy.hero.subtitle}
            </p>
          </div>

          {/* Search Form matching landing page hero input */}
          <form onSubmit={handleSearch} className="mt-7 max-w-2xl" noValidate autoComplete="off">
            <label htmlFor="public-track-input" className="sr-only">
              {copy.hero.inputLabel}
            </label>
            <div className="flex flex-col sm:flex-row gap-2 sm:gap-0 rounded-[12px] bg-white p-1.5 tl-shadow-lg ring-2 ring-transparent transition focus-within:ring-white/60">
              <div className="relative flex-1 flex items-center">
                <input
                  id="public-track-input"
                  type="text"
                  inputMode="text"
                  maxLength={48}
                  spellCheck={false}
                  autoCapitalize="characters"
                  dir={searchInput ? 'ltr' : activeLang === 'ar' ? 'rtl' : 'ltr'}
                  value={searchInput}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    if (validationError) setValidationError('');
                  }}
                  placeholder={copy.hero.placeholder}
                  className={`w-full min-w-0 border-0 bg-transparent px-3.5 py-2.5 text-base font-semibold text-[#0e1430] shadow-none outline-none focus:border-0 focus:ring-0 focus:outline-none placeholder:font-normal placeholder:text-[#9aa0bd] ${
                    activeLang === 'ar' ? 'text-right' : 'text-left'
                  }`}
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setValidationError('');
                    }}
                    aria-label={copy.hero.clearLabel}
                    className="me-1 grid h-7 w-7 shrink-0 place-items-center rounded-full text-[#6b7194] transition-colors hover:bg-[#eef0fa] hover:text-[#0e1430]"
                  >
                    <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center justify-center gap-2 rounded-[8px] bg-[#0019a7] px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-[#00136f] disabled:opacity-60"
              >
                {loading ? (
                  <>
                    <span
                      className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
                      aria-hidden="true"
                    />
                    <span>{copy.hero.searching}</span>
                  </>
                ) : (
                  <>
                    <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                      <circle cx="11" cy="11" r="6.5" />
                      <path d="m16 16 4.5 4.5" />
                    </svg>
                    <span>{copy.hero.submit}</span>
                  </>
                )}
              </button>
            </div>

            {validationError && (
              <p role="alert" className="mt-2.5 text-sm font-bold text-white">
                {validationError}
              </p>
            )}
          </form>

          {/* Subtle Example Consignment Chips */}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-white/75">{copy.hero.examplesLabel}</span>
            {DEMO_PRESETS.map((demo) => (
              <button
                key={demo.id}
                type="button"
                onClick={() => handlePresetClick(demo.id)}
                className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-white hover:text-[#0019a7]"
              >
                <span className="tl-ltr font-mono font-bold">{demo.id}</span>
                <span className="opacity-80">• {demo.tag[activeLang]}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Main Content Surface */}
      <div className="tl-doodle flex-1">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 -mt-10 pb-16 relative z-10">
          {/* Loading State */}
          {loading && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-[18px] bg-white border border-[#e4e7f2] p-10 sm:p-12 tl-shadow-md flex flex-col items-center justify-center text-center gap-3"
            >
              <div
                className="h-10 w-10 rounded-full border-[3px] border-[#eef0fa] border-t-[#0019a7] animate-spin"
                aria-hidden="true"
              />
              <p className="text-base font-extrabold text-[#0e1430]">{copy.loading.title}</p>
              <p className="text-sm text-[#6b7194]">{copy.loading.subtitle}</p>
            </div>
          )}

          {/* Error / Not Found State */}
          {!loading && error && (
            <div
              role="alert"
              className="rounded-[18px] bg-white border border-[#dc2626]/25 p-6 sm:p-8 tl-shadow-md"
            >
              <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                <div className="grid h-12 w-12 shrink-0 place-items-center rounded-[12px] bg-[#fef2f2] text-[#dc2626]">
                  <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                </div>
                <div className="flex-1">
                  <h2 className="text-lg font-extrabold text-[#0e1430]">{copy.error.title}</h2>
                  <p className="mt-1 text-sm font-semibold text-[#dc2626]">{error}</p>
                  <p className="mt-2 text-sm text-[#6b7194]">{copy.error.hint}</p>

                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={handleRetry}
                      className="inline-flex items-center gap-2 rounded-[10px] bg-[#0019a7] px-4 py-2.5 text-xs font-bold text-white transition-colors hover:bg-[#00136f]"
                    >
                      <span>{copy.error.tryAgain}</span>
                    </button>
                    <a
                      href={WHATSAPP_SUPPORT_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 rounded-[10px] border border-[#e4e7f2] bg-white px-4 py-2.5 text-xs font-bold text-[#0e1430] transition-colors hover:bg-[#eef0fa] hover:text-[#0019a7]"
                    >
                      <WhatsAppIcon className="w-4 h-4 text-[#25D366]" />
                      <span>{copy.error.whatsappSupport}</span>
                    </a>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Active Shipment Result View */}
          {!loading && shipment && (
            <ShipmentResultView
              shipment={shipment}
              effectiveStatus={effectiveStatus}
              stepIndex={stepIndex}
              timelineEvents={timelineEvents}
              lastEvent={lastEvent}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              copied={copied}
              onCopy={handleCopy}
              onShareWhatsApp={handleShareWhatsApp}
              onOpenLocationPin={() =>
                navigate(`/track/${encodeURIComponent(shipment.trackingNumber)}/location`)
              }
              onOpenReturns={() =>
                navigate(`/returns/${encodeURIComponent(shipment.trackingNumber)}`)
              }
              apiBaseUrl={API}
              lang={activeLang}
              copy={copy}
            />
          )}

          {/* Empty State Capabilities Grid */}
          {!loading && !shipment && !error && (
            <section aria-label={copy.capabilities.heading} className="pt-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {copy.capabilities.items.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-[18px] bg-white border border-[#e4e7f2] p-6 tl-shadow-sm transition-transform duration-200 hover:-translate-y-0.5"
                  >
                    <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-[12px] bg-[#eef0fa]">
                      {CAPABILITY_ICONS[item.id]}
                    </div>
                    <h2 className="text-base font-extrabold text-[#0e1430]">{item.title}</h2>
                    <p className="mt-1.5 text-sm text-[#6b7194] leading-relaxed">{item.desc}</p>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </PublicTrackingShell>
  );
};

export default PublicTrackingLandingPage;
