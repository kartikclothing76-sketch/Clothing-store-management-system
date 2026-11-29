// Makes the site installable as an app on Android and iOS.
let offer = null; // the browser's own install prompt (Android and desktop Chrome/Edge)
const listeners = new Set();
const tell = () => listeners.forEach((f) => f());

export function registerApp() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e; tell(); });
  window.addEventListener('appinstalled', () => { offer = null; tell(); });
  if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
export const canPrompt = () => Boolean(offer);
export const onChange = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export async function promptInstall() {
  const event = offer;
  offer = null;
  await event.prompt();
  tell();
}
