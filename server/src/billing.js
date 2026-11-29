// All arithmetic is in integer paise. Shelf prices include GST.
// Apparel (since 22 Sep 2025): 5% when the taxable value per piece is up to Rs 2,500, else 18%.
const SLAB_LIMIT = 250000;

function lineAmounts(price, qty, discountPercent) {
  const gross = Math.round(price * 100) * qty;
  const discount = Math.round((gross * discountPercent) / 100);
  const total = gross - discount;
  const rate = total / qty / 1.05 <= SLAB_LIMIT ? 5 : 18;
  const half = Math.round((total - (total * 100) / (100 + rate)) / 2);
  return { rate, discount, total, cgst: half, sgst: half, taxable: total - 2 * half };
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

module.exports = { lineAmounts, financialYear, returnAmounts };
