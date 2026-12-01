const { migrate, tx } = require('./db');
const { foldMain } = require('./stock');
const report = require('./report');
const app = require('./app');
const mailer = require('./mailer');

if ((process.env.JWT_SECRET || '').length < 32) {
  console.error('Set JWT_SECRET in server/.env (at least 32 characters).');
  process.exit(1);
}
const port = process.env.PORT || 4000;
migrate()
  .then(() => tx((c) => foldMain(c)))
  .then(() => {
    app.listen(port, () => console.log(`Clothing store running on http://localhost:${port}`));
    if (!mailer.configured()) return console.log('Email alerts are off (set MAIL_FROM and BREVO_API_KEY or SMTP_URL).');
    let busy = false;
    setInterval(() => {
      if (busy) return;
      busy = true;
      mailer.flushAlerts().catch((e) => console.error('Alert email check failed:', e.message)).finally(() => { busy = false; });
    }, 30000);
    // Monthly and yearly data files: looked for shortly after start, then every 10 minutes.
    const reports = () => report.sendDue().catch((e) => console.error('Data email check failed:', e.message));
    setTimeout(reports, 20000);
    setInterval(reports, 10 * 60 * 1000);
  })
  .catch((e) => { console.error('Could not connect to the database:', e.message); process.exit(1); });
