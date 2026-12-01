// Email for low stock alerts. Configure ONE of:
//   BREVO_API_KEY + MAIL_FROM   (sends over HTTPS; works on hosts that block SMTP, such as Render free)
//   SMTP_URL + MAIL_FROM        (e.g. smtps://user:app-password@smtp.gmail.com:465)
const { q, tx } = require('./db');
const { THRESHOLDS } = require('./stock');

const configured = () => Boolean(process.env.MAIL_FROM && (process.env.BREVO_API_KEY || process.env.SMTP_URL));

async function send({ to, subject, text, attachments = [] }) {
  const from = process.env.MAIL_FROM;
  if (process.env.BREVO_API_KEY) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { email: from, name: 'FashionStore' }, to: [{ email: to }], subject, textContent: text,
        ...(attachments.length && { attachment: attachments.map((a) => ({ name: a.name, content: a.content.toString('base64') })) }) }),
      signal: AbortSignal.timeout(attachments.length ? 60000 : 15000),
    });
    if (!res.ok) throw new Error(`Email service answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return;
  }
  const transport = require('nodemailer').createTransport(process.env.SMTP_URL, { connectionTimeout: 15000, socketTimeout: 15000 });
  await transport.sendMail({ from: { name: 'FashionStore', address: from }, to, subject, text, attachments: attachments.map((a) => ({ filename: a.name, content: a.content })) });
}

/**
 * Send one email per recipient listing their new low stock alerts. Alerts are claimed first so they are not
 * sent twice; if every send for an alert fails it is released and retried, at most 5 times.
 */
async function flushAlerts(deliver = send) {
  // With one shop, both kinds of storage manager look after the one store room and the shop floor refill.
  const single = (await q('SELECT 1 FROM shops WHERE active LIMIT 2')).length === 1;
  const alerts = await tx((c) => q(
    `UPDATE alerts a SET emailed_at=now(), email_attempts=email_attempts+1
     FROM categories cat, shops s
     WHERE cat.id=a.category_id AND s.id=a.shop_id AND a.emailed_at IS NULL AND a.resolved_at IS NULL AND a.email_attempts<5
       AND EXISTS (SELECT 1 FROM users u WHERE u.active AND u.email<>'' AND (
             (a.location='shop' AND u.role='shop_storage' AND u.shop_id=a.shop_id) OR (a.location='storage' AND u.role='main_storage')
             OR ($1 AND u.role IN ('shop_storage','main_storage'))))
     RETURNING a.id, a.location, a.shop_id, a.qty, cat.name AS category, s.name AS shop`, [single], c));
  if (!alerts.length) return 0;
  const users = await q(`SELECT email, role, shop_id FROM users WHERE active AND email<>'' AND role IN ('shop_storage','main_storage')`);
  const delivered = new Set();
  let sent = 0;
  for (const u of users) {
    const mine = alerts.filter((a) => single || (u.role === 'main_storage' ? a.location === 'storage' : a.location === 'shop' && a.shop_id === u.shop_id));
    if (!mine.length) continue;
    const lines = mine.map((a) => `- ${a.shop}: ${a.category} has ${a.qty} pieces in ${a.location === 'shop' ? 'the shop' : 'shop storage'} (limit ${THRESHOLDS[a.location]})`);
    try {
      await deliver({ to: u.email, subject: `Low stock: ${mine.length} item${mine.length > 1 ? 's' : ''} to refill`, text: `Please refill:\n\n${lines.join('\n')}\n` });
      mine.forEach((a) => delivered.add(a.id));
      sent += 1;
    } catch (e) {
      console.error('Low stock email failed:', e.message);
    }
  }
  const failed = alerts.filter((a) => !delivered.has(a.id)).map((a) => a.id);
  if (failed.length) await q('UPDATE alerts SET emailed_at=NULL WHERE id = ANY($1)', [failed]);
  return sent;
}

module.exports = { configured, send, flushAlerts };
