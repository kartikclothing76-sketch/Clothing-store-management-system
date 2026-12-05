// All arithmetic is in integer paise. Shelf prices include GST.
// Apparel (since 22 Sep 2025): 5% when the taxable value per piece is up to Rs 2,500, else 18%.
const SLAB_LIMIT = 250000;

function lineAmounts(price, qty, discountPercent, off = 0, flatRate = null) {
  // `off` is money already taken off the shelf price (a combo's saving); the bill discount applies to the rest.
  const after = Math.round(price * 100) * qty - off;
  const percentOff = Math.round((after * discountPercent) / 100);
  const discount = off + percentOff;
  const total = after - percentOff;
  const rate = flatRate ?? (total / qty / 1.05 <= SLAB_LIMIT ? 5 : 18); // flatRate: the book store theme, where printed books carry no GST
  const half = Math.round((total - (total * 100) / (100 + rate)) / 2);
  return { rate, discount, total, cgst: half, sgst: half, taxable: total - 2 * half };
}

/**
 * Share a combo's price between its items in proportion to their shelf value. `values` and `price` are paise.
 * The shares always add up to the price exactly, and none is more than the item's own value.
 */
function splitCombo(price, values) {
  const all = values.reduce((t, v) => t + v, 0);
  const shares = values.map((v) => Math.floor((v * price) / all));
  let left = price - shares.reduce((t, v) => t + v, 0);
  for (let i = 0; left > 0; i++, left--) shares[i] += 1;
  return shares;
}

/** Indian financial year, e.g. 2026-11-28 -> "2627". */
function financialYear(isoDate) {
  const [y, m] = isoDate.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start).slice(2)}${String(start + 1).slice(2)}`;
}

/**
 * Money for returning `qty` of a bill line when `before` pieces were already returned. Taking the difference of
 * running shares means that returning every piece adds up to exactly what was charged.
 */
function returnAmounts(item, before, qty) {
  const share = (rupees) => {
    const paise = Math.round(rupees * 100);
    return Math.round((paise * (before + qty)) / item.qty) - Math.round((paise * before) / item.qty);
  };
  const total = share(item.total), cgst = share(item.cgst), sgst = share(item.sgst), igst = share(item.igst);
  return { total, cgst, sgst, igst, discount: share(item.discount), taxable: total - cgst - sgst - igst };
}

module.exports = { splitCombo, lineAmounts, financialYear, returnAmounts };
