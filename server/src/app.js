const path = require('path');
const fs = require('fs');
const express = require('express');
const { router: auth, requireAuth } = require('./auth');
const { HttpError } = require('./util');
const { one } = require('./db');

const app = express();
app.disable('x-powered-by');
app.use(require('compression')());
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});
app.use(express.json({ limit: '200kb' }));
app.use((req, res, next) => { req.body ??= {}; next(); });

// Does not touch the database, so pinging it keeps the server awake while the database may still rest.
// `up_minutes` shows whether the server has really been running all along.
app.get('/api/health', (req, res) => res.json({ ok: true, up_minutes: Math.floor(process.uptime() / 60) }));
// Remember that something was changed, so low stock emails are looked for only then.
app.locals.changed = true;
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => { app.locals.changed = true; });
  next();
});
app.use('/api/auth', auth);
const theme = require('./routes/theme');
app.get('/api/brand', theme.publicBrand);
app.get('/api/brand/logo', theme.logo);
app.get('/manifest.webmanifest', theme.manifest);
// Product pictures are not private, and an <img> cannot send the sign-in token.
app.get('/api/photos/:id', async (req, res) => {
  const id = Number(req.params.id);
  const photo = Number.isInteger(id) && id > 0 && id < 2 ** 31
    ? await one('SELECT mime, data FROM product_photos WHERE product_id=$1', [id]) : null;
  if (!photo) return res.status(404).end();
  // The address carries a version number, so a changed photo gets a new address.
  res.set('Cache-Control', 'public, max-age=31536000, immutable').type(photo.mime).send(photo.data);
});
const api = express.Router();
api.use(requireAuth);
for (const name of ['admin', 'inventory', 'sales', 'staff', 'dashboard', 'cash', 'export', 'theme']) api.use(require(`./routes/${name}`));
app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

const dist = path.join(__dirname, '../../client/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(dist, 'index.html')) : next()));
}

app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err.code === '23505') return res.status(409).json({ error: 'That name or code already exists' });
  if (err.name === 'MulterError') return res.status(400).json({ error: 'File is too large (2 MB limit)' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server' });
});

module.exports = app;
