const path = require('path');
const fs = require('fs');
const express = require('express');
const { router: auth, requireAuth } = require('./auth');
const { HttpError } = require('./util');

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

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', auth);
const api = express.Router();
api.use(requireAuth);
for (const name of ['admin', 'inventory', 'sales', 'staff', 'dashboard']) api.use(require(`./routes/${name}`));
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
