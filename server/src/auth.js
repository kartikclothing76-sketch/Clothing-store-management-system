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
  has_pin: Boolean(u.pin_hash), storekeeper: Boolean(u.storekeeper), expires_in: at + SESSION_SECONDS - now(), lock_at: u.lock_at, lock_in: lockIn(u) });
const checkLock = (u) => {
  if (u.role !== 'admin' && lockIn(u) === 0) fail('Your access is locked. Please make the payment for services.', 423);
};
const findUser = (where, params) =>
  one(`SELECT u.*, s.name AS shop_name FROM users u LEFT JOIN shops s ON s.id=u.shop_id WHERE ${where} AND u.active`, params);

const STORE_ROLES = ['shop_storage', 'main_storage'];
/** With only one shop there is only one store room, so either kind of storage manager does all of its work. */
async function oneStore(user) {
  if (!STORE_ROLES.includes(user.role)) return user;
  const shops = await q('SELECT id, name FROM shops WHERE active LIMIT 2');
  if (shops.length === 1 && (user.role === 'main_storage' || user.shop_id === shops[0].id)) {
    Object.assign(user, { role: 'shop_storage', shop_id: shops[0].id, shop_name: shops[0].name, storekeeper: true });
  }
  return user;
}

async function requireAuth(req, res, next) {
  let payload;
  try { payload = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), secret()); }
  catch { fail('Please sign in again', 401); }
  const user = await findUser('u.id=$1', [payload.id]);
  const at = payload.at ?? payload.iat;
  if (!user || user.token_version !== payload.v || now() - at >= SESSION_SECONDS) fail('Please sign in again', 401);
  checkLock(user);
  req.user = await oneStore(user);
  req.loginAt = at;
  next();
}

/** Admin always passes; owner passes wherever a role list does not say "admin only". */
const allow = (...roles) => (req, res, next) => {
  const { role, storekeeper } = req.user;
  if (role === 'admin' || role === 'owner' || roles.includes(role) || (storekeeper && roles.includes('main_storage'))) return next();
  fail('You do not have permission for this', 403);
};
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : fail('Not found', 404));

const MAX_TRIES = 3;
const LOCK_MINUTES = 5;
const lockedFor = (seconds) => fail(`Too many wrong tries. Locked, try again in ${Math.ceil(seconds / 60)} minute(s).`, 429);

/**
 * Run one password or PIN check. Three wrong tries lock the username for five minutes.
 * The try is counted before checking, so many requests sent at once cannot get extra guesses.
 */
async function guarded(username, check, wrong, status) {
  const t = await one(`INSERT INTO login_failures AS f (username, count) VALUES ($1, 1)
    ON CONFLICT (username) DO UPDATE SET
      count = CASE WHEN f.locked_until <= now() THEN 1 ELSE f.count + 1 END,
      locked_until = CASE WHEN f.locked_until <= now() THEN NULL ELSE f.locked_until END,
      updated_at = now()
    RETURNING count, CEIL(EXTRACT(EPOCH FROM locked_until - now()))::int AS wait`, [username]);
  if (t.wait > 0) lockedFor(t.wait);
  const lock = () => q(`UPDATE login_failures SET locked_until = COALESCE(locked_until, now() + make_interval(mins => $2)) WHERE username=$1`, [username, LOCK_MINUTES]);
  if (t.count > MAX_TRIES) { await lock(); lockedFor(LOCK_MINUTES * 60); }
  if (await check()) return q('DELETE FROM login_failures WHERE username=$1', [username]);
  await q(`DELETE FROM login_failures WHERE updated_at < now() - interval '1 day'`);
  if (t.count >= MAX_TRIES) { await lock(); lockedFor(LOCK_MINUTES * 60); }
  return fail(`${wrong}. ${MAX_TRIES - t.count} ${MAX_TRIES - t.count === 1 ? 'try' : 'tries'} left.`, status);
}
const matches = (value, hash) => Boolean(hash) && bcrypt.compare(String(value || ''), hash);
const newPin = (v) => (/^\d{6}$/.test(String(v)) ? bcrypt.hash(String(v), 10) : fail('PIN must be exactly 6 digits'));

const router = express.Router();

// Sign in with a password, or with a PIN (never for the admin).
router.post('/login', async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase().slice(0, 40);
  const usePin = req.body.pin !== undefined;
  const user = await findUser('u.username=$1', [username]);
  const check = async () => Boolean(user) && (usePin
    ? user.role !== 'admin' && matches(req.body.pin, user.pin_hash)
    : matches(req.body.password, user.password_hash));
  try {
    await guarded(username, check, `Wrong username or ${usePin ? 'PIN' : 'password'}`, 401);
  } catch (e) {
    await log(req, 'login.failed', username, null);
    throw e;
  }
  checkLock(user); // only after the password or PIN is known to be right
  await log(req, 'login', `${username}${usePin ? ' (PIN)' : ''}`, user.id);
  const at = now();
  res.json({ token: sign(user, at), user: publicUser(await oneStore(user), at) });
});

// Inside the app, a wrong value answers 400 (401 would sign the user out).
const verify = (req, value, hash, wrong) => guarded(req.user.username, () => matches(value, hash), wrong, 400);
/** Ask for the password again before something that cannot be undone. */
const checkPassword = (req, password) => verify(req, password, req.user.password_hash, 'Password is wrong');
const noAdminPin = (req, res, next) => (req.user.role === 'admin' ? fail('The admin signs in with a password only', 403) : next());

router.post('/pin/check', requireAuth, noAdminPin, async (req, res) => {
  await verify(req, req.body.old_pin, req.user.pin_hash, 'Old PIN is wrong');
  res.json({ ok: true });
});
// Changing a PIN needs the old one; setting the first PIN needs the password.
router.post('/pin', requireAuth, noAdminPin, async (req, res) => {
  const hash = await newPin(req.body.pin);
  if (req.user.pin_hash) await verify(req, req.body.old_pin, req.user.pin_hash, 'Old PIN is wrong');
  else await verify(req, req.body.password, req.user.password_hash, 'Password is wrong');
  await q('UPDATE users SET pin_hash=$1 WHERE id=$2', [hash, req.user.id]);
  await log(req, 'pin.change');
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => res.json(publicUser(req.user, req.loginAt)));

router.post('/password', requireAuth, async (req, res) => {
  const next = String(req.body.next || '');
  if (next.length < 8) fail('New password needs at least 8 characters');
  await verify(req, req.body.current, req.user.password_hash, 'Current password is wrong');
  await q('UPDATE users SET password_hash=$1, token_version=token_version+1 WHERE id=$2', [await bcrypt.hash(next, 10), req.user.id]);
  await log(req, 'password.change');
  res.json({ token: sign({ ...req.user, token_version: req.user.token_version + 1 }, req.loginAt) });
});

module.exports = { router, requireAuth, allow, adminOnly, newPin, checkPassword };
