// Product pictures and category icons, used by billing, stock and the catalog.
import { Footprints, Glasses, Package, Shirt, ShoppingBag, Watch } from 'lucide-react';

const ICONS = [
  [/shoe|foot|sandal|slipper|boot/i, Footprints], [/bag|wallet|purse|luggage/i, ShoppingBag], [/watch/i, Watch],
  [/glass|access|belt|cap/i, Glasses], [/shirt|top|jean|trouser|cloth|dress|kurt|saree|wear|jacket|hood|pant/i, Shirt],
];
export const categoryIcon = (name) => ICONS.find(([re]) => re.test(name))?.[1] || Package;

export function ProductImage({ product, size = 40 }) {
  const id = product.product_id ?? product.id;
  if (product.photo) return <img src={`/api/photos/${id}?v=${product.photo}`} alt="" loading="lazy" />;
  const Icon = categoryIcon(product.category);
  return <Icon size={size} strokeWidth={1.4} aria-hidden="true" />;
}

/** Fit a chosen picture on a small white square, so uploads stay light. */
export async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error('That file is not a picture this browser can read'); });
    const side = 360;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, side, side);
    const scale = Math.min(side / img.width, side / img.height);
    ctx.drawImage(img, (side - img.width * scale) / 2, (side - img.height * scale) / 2, img.width * scale, img.height * scale);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}
