const PDFDocument = require('pdfkit');

const rs = (n) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

const label = (i) => (i.combo ? `${i.name} (Combo: ${i.combo})` : i.name);

// The built-in PDF fonts have no rupee sign or Indian scripts, so amounts are labelled "Rs".
function a4(bill, items) {
  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  const L = 36, W = 523;
  doc.font('Helvetica-Bold').fontSize(18).text(bill.shop_name, { align: 'center' });
  doc.font('Helvetica').fontSize(9).text(bill.shop_address, { align: 'center' })
    .text([bill.shop_phone && `Phone: ${bill.shop_phone}`, bill.shop_gstin && `GSTIN: ${bill.shop_gstin}`].filter(Boolean).join('   '), { align: 'center' });
  doc.moveDown().font('Helvetica-Bold').fontSize(12).text('TAX INVOICE', { align: 'center' }).moveDown(0.5);
  if (bill.status === 'cancelled') doc.fillColor('#c00').text('CANCELLED', { align: 'center' }).fillColor('#000').moveDown(0.5);
  doc.font('Helvetica').fontSize(9)
    .text(`Invoice no: ${bill.bill_no}`).text(`Date: ${when(bill.created_at)}`)
    .text(`Customer: ${bill.customer_name || 'Walk-in'} ${bill.customer_phone}`).text(`Payment: ${bill.payment_mode}`);
  if (bill.supply_state) doc.text(`Deliver to: ${bill.delivery_address}`).text(`Place of supply: ${bill.supply_state_name} (${bill.supply_state})`);
  doc.moveDown();

  const cols = [['Item', 150, 'left'], ['HSN', 40, 'left'], ['Qty', 28, 'right'], ['MRP', 55, 'right'], ['Disc.', 45, 'right'],
    ['Taxable', 60, 'right'], ['GST%', 30, 'right'], ['GST', 50, 'right'], ['Amount', 65, 'right']];
  const row = (cells, bold) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
    const h = Math.max(...cells.map((v, i) => doc.heightOfString(String(v), { width: cols[i][1] - 4 }))) + 6;
    if (doc.y + h > 800) doc.addPage();
    const y = doc.y;
    let x = L;
    cells.forEach((v, i) => { doc.text(String(v), x + 2, y + 3, { width: cols[i][1] - 4, align: cols[i][2] }); x += cols[i][1]; });
    doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.5).strokeColor('#999').stroke();
    doc.y = y + h;
  };
  row(cols.map((c) => c[0]), true);
  items.forEach((i) => row([label(i), i.hsn, i.qty, rs(i.price), rs(i.discount), rs(i.taxable), i.gst_rate, rs(i.cgst + i.sgst + i.igst), rs(i.total)]));

  if (doc.y > 700) doc.addPage();
  doc.moveDown().font('Helvetica').fontSize(10);
  const sum = (label, value, bold) => {
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(label, 330, y, { width: 130 }).text(rs(value), 460, y, { width: 99, align: 'right' });
  };
  if (bill.discount) sum('Discount given', bill.discount);
  sum('Taxable value', bill.taxable);
  if (bill.supply_state) sum('IGST', bill.igst); else { sum('CGST', bill.cgst); sum('SGST', bill.sgst); }
  sum('Total (Rs)', bill.total, true);
  doc.moveDown(2).font('Helvetica').fontSize(8).text('Prices include GST. Thank you for shopping with us.', L, doc.y, { width: W, align: 'center' });
  return doc;
}

function thermal(bill, items) {
  const width = 226.77, m = 10, w = width - 2 * m; // 80 mm roll
  const doc = new PDFDocument({ size: [width, 420 + items.length * 52], margin: m });
  const center = (s, bold, size = 8) => doc.font(bold ? 'Courier-Bold' : 'Courier').fontSize(size).text(s, m, doc.y, { width: w, align: 'center' });
  const pair = (a, b, bold) => {
    const y = doc.y;
    doc.font(bold ? 'Courier-Bold' : 'Courier').fontSize(8).text(b, m, y, { width: w, align: 'right' });
    doc.text(a, m, y, { width: w * 0.65 });
  };
  const rule = () => center('-'.repeat(42));
  center(bill.shop_name, true, 11); center(bill.shop_address);
  if (bill.shop_phone) center(`Ph: ${bill.shop_phone}`);
  if (bill.shop_gstin) center(`GSTIN: ${bill.shop_gstin}`);
  rule(); center('TAX INVOICE', true);
  if (bill.status === 'cancelled') center('*** CANCELLED ***', true, 10);
  center(`${bill.bill_no}  ${when(bill.created_at)}`);
  if (bill.customer_name) center(`Customer: ${bill.customer_name}`);
  if (bill.supply_state) { center(`Deliver to: ${bill.delivery_address}`); center(`Place of supply: ${bill.supply_state_name} (${bill.supply_state})`); }
  rule();
  items.forEach((i) => {
    doc.font('Courier').fontSize(8).text(`${label(i)} [${i.hsn}]`, m, doc.y, { width: w });
    pair(`${i.qty} x ${rs(i.price)} GST ${i.gst_rate}%`, rs(i.total));
  });
  rule();
  if (bill.discount) pair('Discount given', rs(bill.discount));
  pair('Taxable', rs(bill.taxable));
  if (bill.supply_state) pair('IGST', rs(bill.igst)); else { pair('CGST', rs(bill.cgst)); pair('SGST', rs(bill.sgst)); }
  pair('TOTAL Rs', rs(bill.total), true); pair('Paid by', bill.payment_mode);
  rule(); center('Thank you! Visit again.');
  return doc;
}

module.exports = { a4, thermal };
