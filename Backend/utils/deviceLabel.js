/** Urutan penting: Edge dan Opera juga menyebut "Chrome", dan Chrome juga menyebut "Safari". */
const BROWSERS = [
  ['Edge', /Edg(e|A|iOS)?\//], ['Opera', /OPR\//], ['Samsung Internet', /SamsungBrowser\//],
  ['Firefox', /Firefox\/|FxiOS\//], ['Chrome', /Chrome\/|CriOS\//], ['Safari', /Safari\//]
];
const SYSTEMS = [
  ['Android', /Android/], ['iPhone', /iPhone/], ['iPad', /iPad/],
  ['Windows', /Windows/], ['macOS', /Mac OS X/], ['Linux', /Linux/]
];

const match = (list, userAgent) => list.find(([, pattern]) => pattern.test(userAgent))?.[0];

/** "Chrome di Windows" dari User-Agent. */
function deviceLabel(userAgent) {
  const browser = match(BROWSERS, userAgent || '');
  const system = match(SYSTEMS, userAgent || '');
  if (browser && system) return `${browser} di ${system}`;
  return browser || system || 'Perangkat tidak dikenal';
}

module.exports = { deviceLabel };
