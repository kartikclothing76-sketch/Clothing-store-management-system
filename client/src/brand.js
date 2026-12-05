import { useSyncExternalStore } from 'react';

// The name, title, logo and look of the app. It is set by the admin, so it is read from the server.
const WORDS = {
  clothing: { store: 'clothing store', slogan: ['Fashion', 'Beyond Limits'], size: 'Size' },
  books: { store: 'book store', slogan: ['Stories', 'Beyond Limits'], size: 'Edition' },
};
const FALLBACK = { name: 'FashionStore', title: 'Clothing Store Manager', theme: 'clothing', logo: '/fr-icon-192.png' };
let brand = FALLBACK;
try { brand = { ...FALLBACK, ...JSON.parse(localStorage.getItem('brand') || '{}') }; } catch { /* private window */ }
const listeners = new Set();

function apply() {
  document.title = `${brand.name} - ${brand.title}`;
  document.documentElement.dataset.theme = brand.theme;
  for (const [rel, href] of [['icon', brand.logo], ['apple-touch-icon', brand.logo]]) {
    const link = document.querySelector(`link[rel="${rel}"]`);
    if (link) link.href = href;
  }
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', brand.name);
}

export async function loadBrand() {
  try {
    const res = await fetch('/api/brand');
    if (!res.ok) return;
    brand = { ...FALLBACK, ...(await res.json()) };
    try { localStorage.setItem('brand', JSON.stringify(brand)); } catch { /* ignore */ }
    apply();
    listeners.forEach((l) => l());
  } catch { /* the saved look stays */ }
}
apply();
loadBrand();

export function useBrand() {
  const b = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => brand);
  return { ...b, ...(WORDS[b.theme] || WORDS.clothing) };
}
