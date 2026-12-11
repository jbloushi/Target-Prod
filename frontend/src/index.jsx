// Entry point for target-kw.com.
//
// "/" is the marketing landing page: static markup in index.html (#landing-page-shell),
// styled by /landing/landing.css (loaded only on "/" by /landing/boot.js) and enhanced by
// ./landing/main.js. Every other path is the React platform (login, tracking, dashboard…).
// Each side loads only its own code and CSS, so the two never restyle each other.
const path = window.location.pathname;
const isLandingPage = path === '/' || path === '/index.html';

if (isLandingPage) {
  import('./landing/main.js');
} else {
  // drop the landing markup entirely on app routes (no duplicate ids, no stray image fetches)
  document.getElementById('landing-page-shell')?.remove();
  import('./appEntry.jsx');
}
