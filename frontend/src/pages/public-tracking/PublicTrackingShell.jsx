import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

const WHATSAPP_URL = 'https://wa.me/96569095959';
const PHONE_TEL = 'tel:+96569095959';
const PHONE_DISPLAY = '+965 6909 5959';

export const WhatsAppIcon = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.08-.3-.15-1.26-.46-2.39-1.48-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.8.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.21 3.07.15.2 2.1 3.2 5.08 4.49.71.3 1.26.49 1.7.63.71.22 1.36.19 1.87.12.57-.09 1.76-.72 2-1.41.25-.7.25-1.29.18-1.41-.08-.13-.27-.2-.57-.35m-5.42 7.4h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.74.98 1-3.65-.24-.37a9.86 9.86 0 0 1-1.51-5.26c0-5.45 4.44-9.88 9.89-9.88 2.64 0 5.12 1.03 6.99 2.9a9.83 9.83 0 0 1 2.89 6.99c0 5.45-4.44 9.89-9.88 9.89m8.41-18.3A11.82 11.82 0 0 0 12.05 0C5.5 0 .16 5.34.16 11.89c0 2.1.55 4.14 1.59 5.95L.06 24l6.3-1.65a11.88 11.88 0 0 0 5.68 1.45h.01c6.55 0 11.89-5.34 11.89-11.89a11.82 11.82 0 0 0-3.48-8.41Z"
    />
  </svg>
);

const UserIcon = ({ className = 'w-4 h-4' }) => (
  <svg
    viewBox="0 0 24 24"
    className={className}
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0 1 16 0" />
  </svg>
);

export const PublicTrackingShell = ({ lang, copy, onToggleLanguage, children }) => {
  const auth = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isRTL = lang === 'ar';
  let hasStoredToken = false;
  try {
    hasStoredToken = Boolean(typeof window !== 'undefined' && window.localStorage?.getItem('token'));
  } catch {
    hasStoredToken = false;
  }
  const isAuthenticated = Boolean(auth?.isAuthenticated || hasStoredToken);
  const authHref = isAuthenticated ? '/dashboard' : '/login';
  const authLabel = isAuthenticated ? copy.nav.dashboard : copy.nav.login;

  const navItems = [
    { href: '/#about', label: copy.nav.about },
    { href: '/#services', label: copy.nav.services },
    { href: '/#incoming', label: copy.nav.incoming },
    { href: '/#journey', label: copy.nav.howItWorks },
    { href: '/#partners', label: copy.nav.partners },
    { href: '/#contact', label: copy.nav.contact }
  ];

  return (
    <div
      dir={isRTL ? 'rtl' : 'ltr'}
      lang={lang}
      className="tl-public-track min-h-screen flex flex-col bg-[#f5f6fb] text-[#0e1430]"
    >
      <a
        href="#track-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-[10px] focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-[#0019a7]"
      >
        {copy.skipToContent}
      </a>

      {/* Sticky Brand Header matching landing page */}
      <header className="sticky top-0 z-50 border-b border-[#e4e7f2] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-[68px] max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <a href="/" className="shrink-0" aria-label="Target Logistics">
            <img
              src="/landing/logo-dark.svg"
              alt="Target Logistics – الهدف المتحد التجارية"
              width="150"
              height="48"
              className="h-10 w-auto"
            />
          </a>

          <nav
            id="tl-track-nav"
            aria-label="Main navigation"
            className={`${
              mobileMenuOpen ? 'block' : 'hidden'
            } absolute inset-x-0 top-[68px] border-b border-[#e4e7f2] bg-white px-4 py-3 lg:static lg:block lg:border-0 lg:bg-transparent lg:p-0`}
          >
            <ul className="flex flex-col gap-1 text-[0.92rem] font-semibold text-[#6b7194] lg:flex-row lg:items-center">
              {navItems.map((item) => (
                <li key={item.href}>
                  <a
                    href={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className="block rounded-[10px] px-3 py-2 transition-colors hover:bg-[#eef0fa] hover:text-[#0019a7]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
              <li className="mt-1 border-t border-[#e4e7f2] pt-2 sm:hidden">
                <Link
                  to={authHref}
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center gap-2 rounded-[10px] px-3 py-2 font-bold text-[#0019a7] transition-colors hover:bg-[#eef0fa]"
                >
                  <UserIcon className="w-4 h-4" />
                  <span>{authLabel}</span>
                </Link>
              </li>
            </ul>
          </nav>

          <div className="flex items-center gap-2">
            <Link
              to={authHref}
              className="hidden items-center gap-1.5 rounded-[10px] border border-[#e4e7f2] bg-white px-3.5 py-2 text-sm font-bold text-[#0019a7] transition-colors hover:bg-[#eef0fa] sm:inline-flex"
            >
              <UserIcon className="w-4 h-4" />
              <span>{authLabel}</span>
            </Link>

            <button
              type="button"
              onClick={onToggleLanguage}
              className="rounded-[10px] border border-[#e4e7f2] bg-white px-3.5 py-2 text-sm font-bold text-[#0019a7] transition-colors hover:bg-[#eef0fa]"
              aria-label={copy.nav.switchLangSr}
            >
              <span lang={isRTL ? 'en' : 'ar'}>{copy.nav.switchLangLabel}</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="grid h-10 w-10 place-items-center rounded-[10px] border border-[#e4e7f2] bg-white text-[#0e1430] transition-colors hover:bg-[#eef0fa] lg:hidden"
              aria-label={copy.nav.menuLabel}
              aria-expanded={mobileMenuOpen}
              aria-controls="tl-track-nav"
            >
              {mobileMenuOpen ? (
                <svg
                  viewBox="0 0 24 24"
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M4 7h16M4 12h16M4 17h16" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Page Content */}
      <main id="track-main" className="flex-1 flex flex-col">
        {children}
      </main>

      {/* Brand Footer matching landing page */}
      <footer
        className="tl-triangle-cluster text-white mt-auto"
        style={{ '--tl-cluster-size': '120px' }}
      >
        <div
          className="absolute inset-0 -z-[1] bg-[#0019a7]/80 pointer-events-none"
          aria-hidden="true"
        />
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-4 px-4 py-14 text-center sm:px-6">
          <a href="/" aria-label="Target Logistics">
            <img
              src="/landing/logo-white.svg"
              alt="Target Logistics"
              width="200"
              height="63"
              className="h-14 w-auto"
              loading="lazy"
            />
          </a>

          <p className="tl-h2 font-extrabold" lang="ar" dir="rtl">
            {copy.footer.tagline}
          </p>

          <div className="flex flex-wrap items-center justify-center gap-4 text-sm font-bold">
            <a
              href={PHONE_TEL}
              className="tl-ltr text-white/90 transition-colors hover:text-white"
            >
              {PHONE_DISPLAY}
            </a>
            <span className="text-white/30" aria-hidden="true">•</span>
            <a
              href={WHATSAPP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-white/90 transition-colors hover:text-white"
            >
              <WhatsAppIcon className="w-4 h-4 text-[#25D366]" />
              <span>{copy.footer.whatsappSupport}</span>
            </a>
          </div>

          <nav
            aria-label="Footer links"
            className="mt-2 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs font-semibold text-white/80"
          >
            <Link to="/track" className="transition-colors hover:text-white">
              {copy.footer.trackLink}
            </Link>
            <Link to="/returns" className="transition-colors hover:text-white">
              {copy.footer.returnsLink}
            </Link>
            <Link to="/privacy" className="transition-colors hover:text-white">
              {copy.footer.privacyLink}
            </Link>
            <Link to="/terms" className="transition-colors hover:text-white">
              {copy.footer.termsLink}
            </Link>
          </nav>

          <p className="mt-2 text-xs sm:text-sm text-white/70">{copy.footer.copyright}</p>
        </div>
      </footer>
    </div>
  );
};

export default PublicTrackingShell;
