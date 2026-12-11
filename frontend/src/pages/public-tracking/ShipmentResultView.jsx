import React from 'react';
import LocationLabel from '../../components/LocationLabel';
import { PUBLIC_PROGRESS_STEPS } from '../../constants/statusConfig';
import { getEventDisplayMessage } from '../../utils/shipmentDisplay';
import { WhatsAppIcon } from './PublicTrackingShell';
import {
  computeTotalWeight,
  formatDate,
  formatDateTime,
  formatDisplayDateParts,
  getSimpleLocationString,
  resolvePublicEventStatus
} from './trackingHelpers';

const STATUS_BADGE_STYLES = {
  delivered: 'bg-[#ecfdf5] text-[#059669] ring-1 ring-[#059669]/20',
  exception: 'bg-[#fef2f2] text-[#dc2626] ring-1 ring-[#dc2626]/20',
  cancelled: 'bg-[#fef2f2] text-[#dc2626] ring-1 ring-[#dc2626]/20',
  returned: 'bg-[#fffbeb] text-[#d97706] ring-1 ring-[#d97706]/25',
  rto_in_transit: 'bg-[#fffbeb] text-[#d97706] ring-1 ring-[#d97706]/25',
  out_for_delivery: 'bg-[#eef0fa] text-[#0019a7] ring-1 ring-[#0019a7]/20',
  in_transit: 'bg-[#eef0fa] text-[#0019a7] ring-1 ring-[#0019a7]/20',
  picked_up: 'bg-[#eef0fa] text-[#0019a7] ring-1 ring-[#0019a7]/20',
  received_at_hub: 'bg-[#eef0fa] text-[#0019a7] ring-1 ring-[#0019a7]/20',
  verified: 'bg-[#eef0fa] text-[#0019a7] ring-1 ring-[#0019a7]/20',
  booked: 'bg-[#f5f6fb] text-[#0e1430] ring-1 ring-[#e4e7f2]',
  default: 'bg-[#f5f6fb] text-[#6b7194] ring-1 ring-[#e4e7f2]'
};

const getOriginLabel = (origin) => {
  if (!origin) return { city: 'Kuwait', country: 'KW' };
  if (typeof origin === 'string') return { city: origin, country: '' };
  return {
    city: origin.city || origin.formattedAddress || origin.countryCode || 'Kuwait',
    country: origin.countryCode || origin.country || ''
  };
};

const getDestLabel = (destination) => {
  if (!destination) return { city: '—', country: '' };
  if (typeof destination === 'string') return { city: destination, country: '' };
  return {
    city: destination.city || destination.formattedAddress || destination.countryCode || '—',
    country: destination.countryCode || destination.country || ''
  };
};

export const ShipmentResultView = ({
  shipment,
  effectiveStatus,
  stepIndex,
  timelineEvents,
  lastEvent,
  activeTab,
  onTabChange,
  copied,
  onCopy,
  onShareWhatsApp,
  onOpenLocationPin,
  onOpenReturns,
  apiBaseUrl,
  lang,
  copy
}) => {
  const isRTL = lang === 'ar';
  const statusBadgeClass =
    STATUS_BADGE_STYLES[effectiveStatus] || STATUS_BADGE_STYLES.default;
  const statusHeadline =
    copy.statusHeadlines[effectiveStatus] || copy.statusHeadlines.fallback;
  const statusLabel =
    copy.statusBadges[effectiveStatus] || copy.statusBadges.in_transit;

  const originInfo = getOriginLabel(shipment.origin);
  const destInfo = getDestLabel(shipment.destination);
  const totalWeight = computeTotalWeight(shipment);
  const totalPieces = shipment.totalPieces ?? shipment.parcels?.length ?? shipment.pieces?.length ?? 1;
  const hasCod = Number(shipment.codAmount) > 0;
  const progressFraction =
    effectiveStatus === 'cancelled'
      ? 0
      : Math.min(1, Math.max(0, stepIndex / (PUBLIC_PROGRESS_STEPS.length - 1)));

  const lastActivityLocation = lastEvent
    ? getSimpleLocationString(lastEvent.normalizedLocation || lastEvent.location)
    : '';

  return (
    <div className="space-y-6">
      {/* Primary Shipment Status Card */}
      <section
        aria-label={copy.result.progressAria}
        className="rounded-[18px] bg-white tl-shadow-md border border-[#e4e7f2] overflow-hidden"
      >
        <div className="p-5 sm:p-8 space-y-6">
          {/* Top Bar: Tracking Number + Quick Actions + Carrier & Status */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#e4e7f2]">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="tl-ltr font-mono text-lg sm:text-xl font-black tracking-tight text-[#0e1430]">
                {shipment.trackingNumber}
              </span>

              {shipment.dhlTrackingNumber &&
                shipment.dhlTrackingNumber !== shipment.trackingNumber && (
                  <span className="tl-ltr inline-flex items-center gap-1 rounded-full bg-[#f5f6fb] px-2.5 py-1 text-xs font-semibold text-[#6b7194] border border-[#e4e7f2]">
                    <span>{copy.result.dhlReference}:</span>
                    <span className="font-mono text-[#0e1430]">{shipment.dhlTrackingNumber}</span>
                  </span>
                )}

              <button
                type="button"
                onClick={onCopy}
                className="inline-flex items-center gap-1.5 rounded-[10px] border border-[#e4e7f2] bg-white px-3 py-1.5 text-xs font-bold text-[#0e1430] transition-colors hover:border-[#0019a7] hover:bg-[#eef0fa] hover:text-[#0019a7]"
                title={copy.result.copy}
              >
                {copied ? (
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-[#059669]" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 13l4 4L19 7" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
                <span>{copied ? copy.result.copied : copy.result.copy}</span>
              </button>

              <button
                type="button"
                onClick={onShareWhatsApp}
                className="inline-flex items-center gap-1.5 rounded-[10px] bg-[#25D366] px-3 py-1.5 text-xs font-bold text-white transition hover:brightness-95"
                title={copy.result.shareWhatsappTitle}
              >
                <WhatsAppIcon className="w-3.5 h-3.5" />
                <span>{copy.result.shareWhatsapp}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#f5f6fb] px-3 py-1.5 text-xs font-bold text-[#0e1430] border border-[#e4e7f2]">
                <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-[#0019a7]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M1 3h15v13H1zM16 8h4l3 3v5h-7V8z" />
                  <circle cx="5.5" cy="18.5" r="2.5" />
                  <circle cx="18.5" cy="18.5" r="2.5" />
                </svg>
                <span className="tl-ltr">{shipment.carrierCode || shipment.carrier || copy.result.defaultCarrier}</span>
              </span>

              <span className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-extrabold ${statusBadgeClass}`}>
                <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                <span>{statusLabel}</span>
              </span>
            </div>
          </div>

          {/* Status Headline & Last Activity */}
          <div>
            <h2 className="tl-h1 font-black text-[#0e1430]">{statusHeadline}</h2>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-[#6b7194]">
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-[#0019a7] shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 6v6l4 2" />
              </svg>
              <span>
                {lastEvent
                  ? `${copy.result.lastActivity}: ${formatDateTime(
                      lastEvent.localTimestamp || lastEvent.timestamp,
                      lang,
                      copy.result.notAvailable
                    )}${lastActivityLocation ? ` • ${lastActivityLocation}` : ''}`
                  : copy.result.bookedAwaiting}
              </span>
            </p>
          </div>

          {/* Route Corridor + Estimated Delivery */}
          <div className="rounded-[14px] bg-[#f5f6fb] border border-[#e4e7f2] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] bg-[#eef0fa] text-[#0019a7]">
                <svg viewBox="0 0 24 24" className="w-5 h-5 tl-flip-rtl" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z" />
                </svg>
              </div>
              <div>
                <div className="text-xs font-bold text-[#6b7194]">{copy.result.tradeCorridor}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-base sm:text-lg font-extrabold text-[#0e1430]">
                  <span>{originInfo.city}</span>
                  <span className="text-[#0019a7] font-black" aria-hidden="true">
                    {isRTL ? '←' : '→'}
                  </span>
                  <span>{destInfo.city}</span>
                </div>
                {(originInfo.country || destInfo.country) && (
                  <div className="text-xs font-semibold text-[#6b7194]">
                    <span>{originInfo.country}</span>
                    {originInfo.country && destInfo.country && (
                      <span className="mx-1.5" aria-hidden="true">{isRTL ? '←' : '→'}</span>
                    )}
                    <span>{destInfo.country}</span>
                  </div>
                )}
              </div>
            </div>

            {shipment.estimatedDelivery && (
              <div className="sm:border-s sm:border-[#e4e7f2] sm:ps-6">
                <div className="text-xs font-bold text-[#6b7194]">
                  {copy.result.estimatedDelivery}
                </div>
                <div className="mt-0.5 text-base font-extrabold text-[#0019a7]">
                  {formatDate(shipment.estimatedDelivery, lang, copy.result.notAvailable)}
                </div>
              </div>
            )}
          </div>

          {/* 5-Step Brand Progress Track */}
          <div className="pt-2">
            <div className="relative">
              {/* Desktop horizontal rail */}
              <div
                className="hidden sm:block absolute top-5 inset-x-[10%] h-[3px] rounded-full bg-[#eef0fa]"
                aria-hidden="true"
              >
                <div
                  className="h-full rounded-full bg-[#0019a7] transition-all duration-500"
                  style={{ width: `${progressFraction * 100}%` }}
                />
              </div>

              <ol className="grid grid-cols-1 sm:grid-cols-5 gap-3 sm:gap-2 relative">
                {PUBLIC_PROGRESS_STEPS.map((stepKey, idx) => {
                  const isComplete = effectiveStatus !== 'cancelled' && idx <= stepIndex;
                  const isCurrent = effectiveStatus !== 'cancelled' && idx === stepIndex;
                  const isExceptionCurrent = isCurrent && effectiveStatus === 'exception';

                  return (
                    <li
                      key={stepKey}
                      aria-current={isCurrent ? 'step' : undefined}
                      className="flex sm:flex-col items-center gap-3 sm:gap-2.5 sm:text-center"
                    >
                      <span
                        className={`relative z-10 grid h-10 w-10 shrink-0 place-items-center rounded-full text-xs font-extrabold transition-all ${
                          isExceptionCurrent
                            ? 'bg-[#dc2626] text-white ring-4 ring-[#fef2f2]'
                            : isCurrent
                            ? 'bg-[#0019a7] text-white ring-4 ring-[#eef0fa]'
                            : isComplete
                            ? 'bg-[#0019a7] text-white'
                            : 'bg-white text-[#9aa0bd] border-2 border-[#e4e7f2]'
                        }`}
                      >
                        {isComplete && !isExceptionCurrent ? (
                          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M5 13l4 4L19 7" />
                          </svg>
                        ) : isExceptionCurrent ? (
                          <span>!</span>
                        ) : (
                          <span>{idx + 1}</span>
                        )}
                      </span>
                      <span
                        className={`text-xs sm:text-[0.8rem] font-bold ${
                          isExceptionCurrent
                            ? 'text-[#dc2626]'
                            : isCurrent
                            ? 'text-[#0019a7] font-extrabold'
                            : isComplete
                            ? 'text-[#0e1430]'
                            : 'text-[#6b7194]'
                        }`}
                      >
                        {copy.progressSteps[stepKey] || stepKey}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        </div>
      </section>

      {/* Receiver Action Callouts */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Pin Delivery GPS Location CTA */}
        <article
          className="tl-triangle-cluster rounded-[18px] p-6 text-white tl-shadow-md overflow-hidden flex flex-col justify-between"
          style={{ '--tl-cluster-size': '96px' }}
        >
          <div
            className="absolute inset-0 -z-[1] bg-gradient-to-b from-[#0019a7]/90 to-[#00136f]/70 pointer-events-none"
            aria-hidden="true"
          />
          <div className="flex items-start gap-3.5">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] bg-white/15 text-white">
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-extrabold leading-snug">{copy.callouts.gpsTitle}</h3>
              <p className="mt-1 text-xs sm:text-sm text-white/85 leading-relaxed">
                {copy.callouts.gpsDesc}
              </p>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-white/20 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-semibold text-white/80">{copy.callouts.gpsMeta}</span>
            <button
              type="button"
              onClick={onOpenLocationPin}
              className="inline-flex items-center gap-1.5 rounded-[10px] bg-white px-4 py-2 text-xs font-extrabold text-[#0019a7] transition-colors hover:bg-[#eef0fa]"
            >
              <span>{copy.callouts.gpsCta}</span>
            </button>
          </div>
        </article>

        {/* Customer Return & Paperwork */}
        <article className="rounded-[18px] bg-white border border-[#e4e7f2] p-6 tl-shadow-sm flex flex-col justify-between">
          <div className="flex items-start gap-3.5">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] bg-[#eef0fa] text-[#0019a7]">
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-extrabold text-[#0e1430] leading-snug">
                {copy.callouts.returnsTitle}
              </h3>
              <p className="mt-1 text-xs sm:text-sm text-[#6b7194] leading-relaxed">
                {copy.callouts.returnsDesc}
              </p>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-[#e4e7f2] flex flex-wrap items-center justify-between gap-2.5">
            <a
              href={`${apiBaseUrl}/shipments/${encodeURIComponent(shipment.trackingNumber)}/label`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-[10px] border border-[#e4e7f2] bg-white px-3.5 py-2 text-xs font-bold text-[#0e1430] transition-colors hover:border-[#0019a7] hover:bg-[#eef0fa] hover:text-[#0019a7]"
            >
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M6 9V2h12v7" />
                <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                <rect x="6" y="14" width="12" height="8" />
              </svg>
              <span>{copy.callouts.airWaybill}</span>
            </a>

            <button
              type="button"
              onClick={onOpenReturns}
              className="inline-flex items-center gap-1.5 rounded-[10px] bg-[#eef0fa] px-3.5 py-2 text-xs font-bold text-[#0019a7] transition-colors hover:bg-[#0019a7] hover:text-white"
            >
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 14L4 9l5-5" />
                <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
              </svg>
              <span>{copy.callouts.checkReturn}</span>
            </button>
          </div>
        </article>
      </div>

      {/* Detailed Tabs: Dossier, Milestone Timeline, Carrier Telemetry */}
      <section className="rounded-[18px] bg-white border border-[#e4e7f2] tl-shadow-sm overflow-hidden">
        <div className="border-b border-[#e4e7f2] px-4 sm:px-6 overflow-x-auto">
          <div role="tablist" className="flex items-center gap-1 sm:gap-2 min-w-max">
            {[
              { id: 'details', label: copy.tabs.details },
              { id: 'timeline', label: `${copy.tabs.timeline} (${timelineEvents.length})` },
              { id: 'events', label: copy.tabs.events }
            ].map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  aria-selected={isActive}
                  onClick={() => onTabChange(tab.id)}
                  className={`relative px-4 py-4 text-sm font-bold transition-colors whitespace-nowrap ${
                    isActive
                      ? 'text-[#0019a7]'
                      : 'text-[#6b7194] hover:text-[#0e1430]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {isActive && (
                    <span
                      className="absolute inset-x-3 bottom-0 h-[3px] rounded-t-full bg-[#0019a7]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="p-5 sm:p-6">
          {/* Tab 1: Shipment Dossier */}
          {activeTab === 'details' && (
            <div className="space-y-4">
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div className="rounded-[14px] bg-[#f5f6fb] border border-[#e4e7f2] p-4">
                  <dt className="text-xs font-bold text-[#6b7194]">{copy.dossier.totalPieces}</dt>
                  <dd className="mt-1 text-lg font-extrabold text-[#0e1430] tl-tabular">
                    {copy.dossier.units(totalPieces)}
                  </dd>
                </div>

                <div className="rounded-[14px] bg-[#f5f6fb] border border-[#e4e7f2] p-4">
                  <dt className="text-xs font-bold text-[#6b7194]">{copy.dossier.shipmentType}</dt>
                  <dd className="mt-1 text-lg font-extrabold text-[#0e1430]">
                    {shipment.shipmentType === 'documents'
                      ? copy.dossier.documentExpress
                      : copy.dossier.airParcel}
                  </dd>
                </div>

                <div className="rounded-[14px] bg-[#f5f6fb] border border-[#e4e7f2] p-4">
                  <dt className="text-xs font-bold text-[#6b7194]">{copy.dossier.grossWeight}</dt>
                  <dd className="mt-1 text-lg font-extrabold text-[#0e1430] tl-tabular">
                    {totalWeight ? (
                      <span className="tl-ltr">{totalWeight} kg</span>
                    ) : (
                      copy.result.notAvailable
                    )}
                  </dd>
                </div>

                <div className="rounded-[14px] bg-[#f5f6fb] border border-[#e4e7f2] p-4">
                  <dt className="text-xs font-bold text-[#6b7194]">{copy.dossier.chargeableWeight}</dt>
                  <dd className="mt-1 text-base font-extrabold text-[#0e1430] tl-tabular">
                    {shipment.chargeableWeight ? (
                      <span className="tl-ltr">{shipment.chargeableWeight} kg</span>
                    ) : (
                      copy.dossier.calculatedAtHub
                    )}
                  </dd>
                </div>

                <div className="rounded-[14px] bg-[#f5f6fb] border border-[#e4e7f2] p-4">
                  <dt className="text-xs font-bold text-[#6b7194]">{copy.dossier.bookingDate}</dt>
                  <dd className="mt-1 text-base font-extrabold text-[#0e1430]">
                    {formatDate(shipment.createdAt, lang, copy.result.notAvailable)}
                  </dd>
                </div>

                <div className="rounded-[14px] bg-[#f5f6fb] border border-[#e4e7f2] p-4">
                  <dt className="text-xs font-bold text-[#6b7194]">
                    {hasCod ? copy.dossier.codLabel : copy.dossier.paymentTerms}
                  </dt>
                  <dd className="mt-1 text-base font-extrabold text-[#0e1430]">
                    {hasCod ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tl-ltr tl-tabular text-[#0019a7]">
                          {Number(shipment.codAmount).toFixed(3)} {shipment.codCurrency || 'KWD'}
                        </span>
                        {shipment.codStatus && (
                          <span className="rounded-full bg-[#eef0fa] px-2.5 py-0.5 text-[11px] font-bold text-[#0019a7]">
                            {copy.dossier.codStatus[shipment.codStatus] || shipment.codStatus}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span>{shipment.paymentMethod || copy.dossier.prepaidDefault}</span>
                    )}
                  </dd>
                </div>
              </dl>

              {/* Dangerous Goods Notice */}
              {shipment.isDangerousGoods && (
                <div className="rounded-[14px] bg-[#fffbeb] border border-[#d97706]/30 p-4 flex items-start gap-3">
                  <svg viewBox="0 0 24 24" className="w-5 h-5 text-[#d97706] shrink-0 mt-0.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                  <div className="text-xs sm:text-sm text-[#0e1430]">
                    <strong className="block font-extrabold text-[#d97706]">
                      {copy.dossier.dgrTitle}
                    </strong>
                    <span className="text-[#6b7194]">
                      {copy.dossier.dgrDetail(
                        shipment.dgClass || '9',
                        shipment.unNumber || 'UN3481',
                        shipment.properShippingName || 'Lithium Ion Batteries'
                      )}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Milestone Timeline */}
          {activeTab === 'timeline' && (
            <div>
              {timelineEvents.length === 0 ? (
                <div className="py-10 text-center text-[#6b7194]">
                  <p className="text-sm font-medium">{copy.timeline.empty}</p>
                </div>
              ) : (
                <ol className="relative space-y-6 ps-7 before:absolute before:start-2.5 before:top-2 before:bottom-2 before:w-[2px] before:bg-[#e4e7f2]">
                  {timelineEvents.map((evt, idx) => {
                    const dateParts = formatDisplayDateParts(evt, lang, copy.result.notAvailable);
                    const isLatest = idx === 0;
                    const evtNorm = resolvePublicEventStatus(evt);
                    const isExc = evtNorm === 'exception';
                    const isResolvedExc = isExc && (effectiveStatus !== 'exception' || idx > 0);
                    const collapsed = Number(evt.collapsedCount || evt.occurrences || 1);

                    let dotClass = 'bg-white border-2 border-[#e4e7f2]';
                    if (evtNorm === 'delivered') {
                      dotClass = 'bg-[#059669] border-2 border-[#059669] ring-4 ring-[#ecfdf5]';
                    } else if (isExc && !isResolvedExc) {
                      dotClass = 'bg-[#dc2626] border-2 border-[#dc2626] ring-4 ring-[#fef2f2]';
                    } else if (isResolvedExc) {
                      dotClass = 'bg-[#d97706] border-2 border-[#d97706] ring-4 ring-[#fffbeb]';
                    } else if (isLatest) {
                      dotClass = 'bg-[#0019a7] border-2 border-[#0019a7] ring-4 ring-[#eef0fa]';
                    }

                    return (
                      <li key={`${evt.timestamp}-${idx}`} className="relative">
                        <span
                          className={`absolute -start-7 top-1.5 h-4 w-4 rounded-full ${dotClass}`}
                          aria-hidden="true"
                        />
                        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {isExc && (
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                                  isResolvedExc
                                    ? 'bg-[#fffbeb] text-[#d97706]'
                                    : 'bg-[#fef2f2] text-[#dc2626]'
                                }`}
                              >
                                {isResolvedExc
                                  ? copy.timeline.resolvedHold
                                  : copy.timeline.exceptionHold}
                              </span>
                            )}
                            <span className="text-sm font-extrabold text-[#0e1430]">
                              {getEventDisplayMessage(evt, evt.status || 'Status update')}
                            </span>
                            {collapsed > 1 && (
                              <span className="tl-ltr rounded-full bg-[#eef0fa] px-2 py-0.5 font-mono text-[11px] font-bold text-[#0019a7]">
                                x{collapsed}
                              </span>
                            )}
                          </div>
                          <div className="tl-ltr tl-tabular text-xs font-semibold text-[#6b7194]">
                            {dateParts.date}
                            {dateParts.time ? ` • ${dateParts.time}` : ''}
                          </div>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <LocationLabel
                            location={evt.normalizedLocation || evt.location}
                            className="text-xs font-medium text-[#6b7194]"
                          />
                          {evt.source && (
                            <span className="rounded-full bg-[#f5f6fb] border border-[#e4e7f2] px-2.5 py-0.5 text-[11px] font-semibold text-[#6b7194]">
                              {evt.source === 'carrier'
                                ? copy.timeline.carrierNetwork
                                : copy.timeline.targetHub}
                            </span>
                          )}
                        </div>

                        {/* Proof of Delivery (POD) Details */}
                        {evt.pod && (
                          <div className="mt-3 rounded-[14px] bg-[#ecfdf5] border border-[#059669]/25 p-4">
                            <div className="text-xs font-extrabold text-[#059669]">
                              {copy.timeline.podTitle}
                            </div>
                            <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-[#0e1430]">
                              {evt.pod.recipientName && (
                                <div>
                                  <span className="text-[#6b7194]">{copy.timeline.podRecipient}: </span>
                                  <strong className="font-bold">{evt.pod.recipientName}</strong>
                                </div>
                              )}
                              {evt.pod.recipientRelationship && (
                                <div>
                                  <span className="text-[#6b7194]">{copy.timeline.podRelationship}: </span>
                                  <strong className="font-bold">{evt.pod.recipientRelationship}</strong>
                                </div>
                              )}
                              {evt.pod.driverName && (
                                <div>
                                  <span className="text-[#6b7194]">{copy.timeline.podDriver}: </span>
                                  <strong className="font-bold">{evt.pod.driverName}</strong>
                                </div>
                              )}
                            </div>
                            {evt.pod.signatureDataUrl && (
                              <div className="mt-3 inline-block rounded-[10px] bg-white p-2 border border-[#059669]/20">
                                <img
                                  src={evt.pod.signatureDataUrl}
                                  alt={copy.timeline.podSignatureAlt}
                                  className="h-14 w-auto max-w-[200px] object-contain"
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          )}

          {/* Tab 3: Carrier Telemetry Table */}
          {activeTab === 'events' && (
            <div>
              {timelineEvents.length === 0 ? (
                <div className="py-10 text-center text-[#6b7194]">
                  <p className="text-sm font-medium">{copy.telemetry.empty}</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-xs sm:text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-[#e4e7f2] text-[#6b7194]">
                        <th className="py-3 pe-4 text-start font-bold">{copy.telemetry.colTime}</th>
                        <th className="py-3 pe-4 text-start font-bold">{copy.telemetry.colEvent}</th>
                        <th className="py-3 pe-4 text-start font-bold">{copy.telemetry.colLocation}</th>
                        <th className="py-3 pe-4 text-start font-bold">{copy.telemetry.colSource}</th>
                        <th className="py-3 text-start font-bold">{copy.telemetry.colOccurrences}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e4e7f2]">
                      {timelineEvents.map((evt, idx) => {
                        const dateParts = formatDisplayDateParts(evt, lang, copy.result.notAvailable);
                        const collapsed = Number(evt.collapsedCount || evt.occurrences || 1);
                        return (
                          <tr
                            key={`${evt.timestamp}-${idx}`}
                            className="hover:bg-[#f5f6fb]/70 transition-colors"
                          >
                            <td className="py-3 pe-4 whitespace-nowrap tl-ltr tl-tabular font-mono text-xs text-[#6b7194]">
                              {dateParts.date} {dateParts.time}
                            </td>
                            <td className="py-3 pe-4 font-bold text-[#0e1430]">
                              {getEventDisplayMessage(evt)}
                            </td>
                            <td className="py-3 pe-4 text-[#6b7194]">
                              <LocationLabel location={evt.normalizedLocation || evt.location} />
                            </td>
                            <td className="py-3 pe-4">
                              <span className="inline-flex rounded-full bg-[#f5f6fb] border border-[#e4e7f2] px-2.5 py-0.5 text-[11px] font-semibold text-[#6b7194]">
                                {evt.source === 'carrier'
                                  ? copy.timeline.carrierNetwork
                                  : copy.timeline.targetHub}
                              </span>
                            </td>
                            <td className="py-3 tl-tabular font-mono text-xs">
                              {collapsed > 1 ? (
                                <span className="rounded-full bg-[#eef0fa] px-2 py-0.5 font-bold text-[#0019a7]">
                                  x{collapsed}
                                </span>
                              ) : (
                                <span className="text-[#6b7194]">1</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

export default ShipmentResultView;
