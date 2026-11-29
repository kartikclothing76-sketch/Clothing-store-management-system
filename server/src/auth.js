const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { q, one } = require('./db');
const { fail, log } = require('./util');

const secret = () => process.env.JWT_SECRET;
const publicUser = (u) => ({ id: u.id, name: u.name, username: u.username, email: u.email, role: u.role, shop_id: u.shop_id, shop_name: u.shop_name });
const sign = (u) => jwt.sign({ id: u.id, v: u.token_version }, secret(), { expiresIn: '12h' });
const findUser = (where, params) =>
  one(`SELECT u.*, s.name AS shop_name FROM users u LEFT JOIN shops s ON s.id=u.shop_id WHERE ${where} AND u.active`, params);

async function requireAuth(req, res, next) {
  let payload;
  try { payload = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), secret()); }
  catch { fail('Please sign in again', 401); }
  const user = await findUser('u.id=$1', [payload.id]);
  if (!user || user.token_version !== payload.v) fail('Please sign in again', 401);
  req.user = user;
  next();
}

/** Admin always passes; owner passes wherever a role list does not say "admin only". */
const allow = (...roles) => (req, res, next) => {
  if (req.user.role === 'admin' || req.user.role === 'owner' || roles.includes(req.user.role)) return next();
  fail('You do not have permission for this', 403);
};
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : fail('Not found', 404));

const failures = new Map(); // username+ip -> {count, until}
const router = express.Router();

router.post('/login', async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const key = `${username}|${req.ip}`;
  const f = failures.get(key);
  if (f && f.count >= 5 && Date.now() < f.until) fail('Too many failed attempts. Try again in 15 minutes.', 429);
  const user = await findUser('u.username=$1', [username]);
  if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.password_hash))) {
    failures.set(key, { count: (f && Date.now() < f.until ? f.count : 0) + 1, until: Date.now() + 15 * 60000 });
    await log(req, 'login.failed', username, null);
    fail('Wrong username or password', 401);
  }
  failures.delete(key);
  await log(req, 'login', username, user.id);
  res.json({ token: sign(user), user: publicUser(user) });
});

router.get('/me', requireAuth, (req, res) => res.json(publicUser(req.user)));

router.post('/password', requireAuth, async (req, res) => {
  const next = String(req.body.next || '');
  if (next.length < 8) fail('New password needs at least 8 characters');
  if (!(await bcrypt.compare(String(req.body.current || ''), req.user.password_hash))) fail('Current password is wrong');
  await q('UPDATE users SET password_hash=$1, token_version=token_version+1 WHERE id=$2', [await bcrypt.hash(next, 10), req.user.id]);
  await log(req, 'password.change');
  res.json({ token: sign({ ...req.user, token_version: req.user.token_version + 1 }) });
});

module.exports = { router, requireAuth, allow, adminOnly };
