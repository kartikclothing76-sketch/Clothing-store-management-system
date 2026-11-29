// In-store EAN-13 codes start with "2", a range reserved for a shop's own use.
function ean13(id) {
  const body = `2${String(id).padStart(11, '0')}`;
  const sum = [...body].reduce((t, d, i) => t + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}
module.exports = { ean13 };
