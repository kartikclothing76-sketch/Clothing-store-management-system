const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { q, one } = require('./db');
const { fail, log } = require('./util');

const secret = () => process.env.JWT_SECRET;
const SESSION_SECONDS = 8 * 60 * 60; // everyone is signed out 8 hours after signing in
const now = () => Math.floor(Date.now() / 1000);
/** `at` is when the password was typed; a new token never extends that session. */
const sign = (u, at = now()) => jwt.sign({ id: u.id, v: u.token_version, at, exp: at + SESSION_SECONDS }, secret());
const lockIn = (u) => (u.lock_at ? Math.max(0, Math.ceil((u.lock_at - Date.now()) / 1000)) : null);
// Times left are sent as seconds, so a wrong clock on the user's device does not matter.
const publicUser = (u, at) => ({ id: u.id, name: u.name, username: u.username, email: u.email, role: u.role, shop_id: u.shop_id, shop_name: u.shop_name,
  expires_in: at + SESSION_SECONDS - now(), lock_at: u.lock_at, lock_in: lockIn(u) });
const checkLock = (u) => {
  if (u.role !== 'admin' && lockIn(u) === 0) fail('Your access is locked. Please make the payment for services.', 423);
};
const findUser = (where, params) =>
  one(`SELECT u.*, s.name AS shop_name FROM users u LEFT JOIN shops s ON s.id=u.shop_id WHERE ${where} AND u.active`, params);

async function requireAuth(req, res, next) {
  let payload;
  try { payload = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), secret()); }
  catch { fail('Please sign in again', 401); }
  const user = await findUser('u.id=$1', [payload.id]);
  const at = payload.at ?? payload.iat;
  if (!user || user.token_version !== payload.v || now() - at >= SESSION_SECONDS) fail('Please sign in again', 401);
  checkLock(user);
  req.user = user;
  req.loginAt = at;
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
  checkLock(user); // only after the password is known to be right
  await log(req, 'login', username, user.id);
  const at = now();
  res.json({ token: sign(user, at), user: publicUser(user, at) });
});

router.get('/me', requireAuth, (req, res) => res.json(publicUser(req.user, req.loginAt)));

router.post('/password', requireAuth, async (req, res) => {
  const next = String(req.body.next || '');
  if (next.length < 8) fail('New password needs at least 8 characters');
  if (!(await bcrypt.compare(String(req.body.current || ''), req.user.password_hash))) fail('Current password is wrong');
  await q('UPDATE users SET password_hash=$1, token_version=token_version+1 WHERE id=$2', [await bcrypt.hash(next, 10), req.user.id]);
  await log(req, 'password.change');
  res.json({ token: sign({ ...req.user, token_version: req.user.token_version + 1 }, req.loginAt) });
});

module.exports = { router, requireAuth, allow, adminOnly };
