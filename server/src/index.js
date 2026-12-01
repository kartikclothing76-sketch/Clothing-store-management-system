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

// Render's free plan stops a server after 15 minutes without visitors. Render gives the public address in
// RENDER_EXTERNAL_URL; asking for it every 10 minutes counts as a visit. Set KEEP_AWAKE=off to stop this.
function keepAwake() {
  const url = process.env.RENDER_EXTERNAL_URL;
  if (!url || process.env.KEEP_AWAKE === 'off') return;
  console.log('Keeping the server awake: visiting its own address every 10 minutes.');
  setInterval(() => {
    fetch(`${url}/api/health`, { signal: AbortSignal.timeout(20000) })
      .then((res) => { if (!res.ok) console.error('Keep awake visit answered', res.status); })
      .catch((e) => console.error('Keep awake visit failed:', e.message));
  }, 10 * 60 * 1000);
}
migrate()
  .then(() => tx((c) => foldMain(c)))
  .then(() => {
    app.listen(port, () => console.log(`Clothing store running on http://localhost:${port}`));
    keepAwake();
    if (!mailer.configured()) return console.log('Email alerts are off (set MAIL_FROM and BREVO_API_KEY or SMTP_URL).');
    // The free database rests when nothing asks it anything and has a monthly limit, so nothing here polls it.
    let busy = false;
    setInterval(() => {
      if (busy || !app.locals.changed) return;
      busy = true;
      app.locals.changed = false;
      mailer.flushAlerts().catch((e) => console.error('Alert email check failed:', e.message)).finally(() => { busy = false; });
    }, 30000);
    let checked = null;
    const reports = () => {
      if (!report.timeToCheck(checked)) return;
      checked = new Date();
      report.sendDue().catch((e) => console.error('Data email check failed:', e.message));
    };
    setTimeout(reports, 20000);
    setInterval(reports, 10 * 60 * 1000);
  })
  .catch((e) => { console.error('Could not connect to the database:', e.message); process.exit(1); });
