/* global document, location, navigator, URLSearchParams */
/* Target landing boot (runs in <head>, external file so CSP `script-src 'self'` allows it).
 * - On "/" only: mark <html> as the landing, choose Arabic/RTL or English/LTR before
 *   first paint (?lang=en|ar wins, else Arabic unless the browser isn't Arabic), and,
 *   when the script tag carries data-css, load the precompiled landing stylesheet
 *   synchronously so there is no flash of unstyled content.
 * - Any other path (the React app): mark <html> as the app so the landing markup is
 *   hidden and nothing about the app's language/direction changes.
 */
(function () {
  var h = document.documentElement;
  var p = location.pathname;
  var me = document.currentScript;
  if (p !== "/" && p !== "/index.html") { h.classList.add("is-app"); return; }
  h.classList.add("is-landing");
  var q = new URLSearchParams(location.search).get("lang");
  var en = q === "en" || (!q && (navigator.language || "").toLowerCase().indexOf("ar") !== 0);
  h.lang = en ? "en" : "ar";
  h.dir = en ? "ltr" : "rtl";
  var css = me && me.getAttribute("data-css");
  // document.write keeps the stylesheet render-blocking (same-origin, so no intervention)
  if (css) document.write('<link rel="stylesheet" href="' + css + '">');
})();
