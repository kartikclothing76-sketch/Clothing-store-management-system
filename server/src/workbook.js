// Excel files with one sheet per list.
const when = (d) => (d ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '');
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** sheets: [{ name, columns: [[header, key, width]], rows }] */
function build(sheets) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    ws.columns = s.columns.map(([header, key, width]) => ({ header, key, width: width || 18 }));
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    s.rows.forEach((r) => ws.addRow(r));
  }
  return wb;
}
async function sendWorkbook(res, filename, sheets) {
  res.setHeader('Content-Type', XLSX);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await build(sheets).xlsx.write(res);
  res.end();
}
const toBuffer = async (sheets) => Buffer.from(await build(sheets).xlsx.writeBuffer());

module.exports = { when, sendWorkbook, toBuffer };
