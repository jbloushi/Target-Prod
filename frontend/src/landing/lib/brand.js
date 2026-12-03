// Brand tokens + geometry for JS and three.js. Colours are read from the
// same CSS variables Tailwind uses (src/styles/tokens.css): never hard-code
// brand colours in a scene.
const NAMES = ["royal", "royal-deep", "tint", "ink", "slate", "surface", "white", "line", "logo"];

export function readBrand(el = document.documentElement) {
  const cs = getComputedStyle(el);
  const out = {};
  for (const n of NAMES) out[n] = cs.getPropertyValue(`--color-${n}`).trim();
  return out;
}

// The app icon: the forward-pointing triangle ("direction, progress") and
// the "t", traced from the official wordmark. viewBox 0 0 70 72.
export const MARK = {
  viewBox: "0 0 70 72",
  triangle:
    "M4.17,41.40C3.48,41.10 2.42,40.12 2.03,39.42C1.77,38.96 1.75,37.44 1.70,22.12C1.67,10.38 1.71,5.12 1.84,4.64C2.06,3.81 3.19,2.55 4.08,2.15C4.98,1.74 6.18,1.75 7.01,2.17C7.62,2.48 10.27,5.11 14.42,9.51C15.34,10.48 17.73,13.02 19.75,15.15C24.08,19.74 24.38,20.15 24.47,21.60C24.570,23.16 24.25,23.65 20.88,27.18C19.25,28.88 17.47,30.75 16.92,31.34C12.99,35.60 7.51,41.09 6.92,41.36C6.11,41.72 4.96,41.74 4.17,41.40Z",
  t: "M43.33,68.94C43.29,68.90 42.30,68.71 41.13,68.51C37.74,67.95 35.53,67.01 32.96,65.05C29.29,62.24 26.95,58.02 26.22,52.92C25.88,50.57 25.69,32.63 25.99,31.52C26.23,30.66 27.29,29.35 30.10,26.50C32.52,24.03 33.16,23.02 33.17,21.68C33.17,20.47 32.60,19.60 30.18,17.08C27.16,13.94 26.21,12.78 25.99,11.97C25.88,11.55 25.830,9.99 25.86,7.83C25.92,4.39 25.92,4.36 26.33,3.92L26.75,3.48L30.92,3.53C35.71,3.59 36.02,3.67 37.31,5.07C38.79,6.69 38.91,7.17 38.96,11.83C38.99,14.08 39.04,16.08 39.09,16.29C39.25,17.00 39.69,17.08 43.83,17.17L47.75,17.25L48.63,17.74C49.77,18.37 50.91,19.60 51.47,20.80C51.87,21.66 51.91,21.94 51.91,23.70C51.92,26.64 52.46,26.40 45.50,26.47L39.85,26.52L39.42,27.02L39.00,27.53L39.00,38.45C39.00,48.86 39.02,49.45 39.35,51.14C39.55,52.15 39.89,53.27 40.14,53.75C40.72,54.83 42.19,56.29 43.34,56.92C44.23,57.41 44.30,57.42 46.67,57.42C48.99,57.42 49.12,57.40 50.06,56.94C50.61,56.67 51.51,56.00 52.08,55.44C53.14,54.40 53.33,53.98 54.26,50.83C54.33,50.60 54.43,47.03 54.48,42.89L54.58,35.36L55.00,34.92L55.42,34.47L59.25,34.53C62.61,34.58 63.15,34.62 63.67,34.90C64.79,35.50 65.64,36.33 66.11,37.29L66.58,38.25L66.63,43.24C66.74,53.61 66.13,56.68 63.08,61.27C61.63,63.44 60.53,64.50 58.20,65.95C54.65,68.16 52.03,68.85 46.75,68.96C44.91,68.99 43.38,68.99 43.33,68.94Z",
};

// The six core shapes and what each one means (guidelines §04). These drive
// the doodle pattern, section icons and the hero scene, in this order.
export const SHAPES = [
  { id: "circle", en: "People", ar: "الناس" },
  { id: "triangle", en: "Direction", ar: "الاتجاه" },
  { id: "square", en: "Places", ar: "الأماكن" },
  { id: "wave", en: "Movement", ar: "الحركة" },
  { id: "cross", en: "Connection", ar: "التواصل" },
  { id: "plus", en: "Possibilities", ar: "الإمكانيات" },
];

// 24x24 stroke icons of the core shapes (shared by sheet + page)
export const SHAPE_PATHS = {
  circle: '<circle cx="12" cy="12" r="7.5"/>',
  triangle: '<path d="M12 4.5 20 18.5H4z"/>',
  square: '<rect x="5" y="5" width="14" height="14"/>',
  wave: '<path d="M2.5 12q2.4-4 4.75 0t4.75 0 4.75 0 4.75 0"/>',
  cross: '<path d="m6 6 12 12M18 6 6 18"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
};

export const TAGLINES = {
  primary: { en: "Moving possibilities for a brighter tomorrow.", ar: "نحطها على يمناك" },
  reach: { en: "Logistics beyond boundaries." },
  trust: { en: "Expertise that delivers.", ar: "خبرة لا تضاهى" },
  pillars: { en: "People · Places · Possibilities" },
};
