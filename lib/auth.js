'use strict';
/*
 * Member accounts for MAD DOPE RECORD POOL.
 * - Sign-up: email + password (username / DJ name optional, editable later).
 * - Sign-in: ONE field accepting email OR username. The identifier is
 *   matched WITHOUT case (phones autocapitalize); the password stays
 *   case sensitive.
 * - Passwords: Node scrypt with a per-user random salt. Never stored plain.
 * - Sessions: a signed token cookie (HMAC) with a 10-year Max-Age — once a
 *   member signs up on a device, that device stays signed in. The token is
 *   stateless, so it survives server restarts and redeploys; if the user
 *   store was wiped by a redeploy, a valid token restores the account
 *   (name/email from the token) and the next password sign-in re-claims it
 *   by setting the password again.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./store');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(test, 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function loadUsers() { return store.load('users.json', { users: [] }); }
function saveUsers(data) { store.save('users.json', data); }

function publicUser(u) {
  return { id: u.id, email: u.email, username: u.username, created: u.created };
}

function normId(s) { return String(s || '').trim().toLowerCase(); }

function findByIdentifier(identifier) {
  const want = normId(identifier);
  if (!want) return null;
  const { users } = loadUsers();
  return users.find(u => normId(u.email) === want || normId(u.username) === want) || null;
}
function findById(id) {
  const { users } = loadUsers();
  return users.find(u => u.id === id) || null;
}

function createUser({ email, password, username }) {
  const data = loadUsers();
  const existing = data.users.find(u => normId(u.email) === normId(email));
  if (existing) {
    // A restored account (user store wiped by a redeploy, brought back by a
    // still-valid login token) has no password yet — signing up again with
    // the same email re-claims it instead of erroring.
    if (!existing.pass) {
      existing.pass = hashPassword(password);
      const name = (username || '').trim();
      if (name && !data.users.some(u => u.id !== existing.id && normId(u.username) === normId(name))) {
        existing.username = name;
      }
      delete existing.restored;
      saveUsers(data);
      return { user: existing };
    }
    return { error: 'An account with that email already exists — try signing in.' };
  }
  const name = (username || '').trim();
  if (name && data.users.some(u => normId(u.username) === normId(name))) {
    return { error: 'That DJ name is already taken.' };
  }
  const user = {
    id: crypto.randomUUID(),
    email,
    username: name,
    pass: hashPassword(password),
    created: new Date().toISOString()
  };
  data.users.push(user);
  saveUsers(data);
  return { user };
}

function updateUser(id, patch) {
  const data = loadUsers();
  const user = data.users.find(u => u.id === id);
  if (!user) return { error: 'User not found.' };
  if (patch.username !== undefined) {
    const name = String(patch.username).trim();
    if (name && data.users.some(u => u.id !== id && normId(u.username) === normId(name))) {
      return { error: 'That DJ name is already taken.' };
    }
    user.username = name;
  }
  saveUsers(data);
  return { user };
}

function setPassword(id, password) {
  const data = loadUsers();
  const user = data.users.find(u => u.id === id);
  if (!user) return { error: 'User not found.' };
  user.pass = hashPassword(password);
  delete user.restored;
  saveUsers(data);
  return { user };
}

/* --- sessions: signed permanent tokens ---
 * Token = base64url(payload) + '.' + HMAC-SHA256(payload). The payload
 * carries id/email/username so a valid token can restore an account whose
 * record was wiped by a redeploy. No server-side session store, no expiry:
 * the cookie's 10-year Max-Age is the lifetime. */
let _secret = null;
function sessionSecret() {
  if (_secret) return _secret;
  if (process.env.SESSION_SECRET) { _secret = process.env.SESSION_SECRET; return _secret; }
  const file = path.join(store.DATA_DIR, 'session-secret.txt');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved) { _secret = saved; return _secret; }
  } catch { /* first boot */ }
  _secret = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(file, _secret); } catch { /* read-only fs: in-memory only */ }
  return _secret;
}

function signPayload(payloadB64) {
  return crypto.createHmac('sha256', sessionSecret()).update(payloadB64).digest('hex');
}

function createSession(user) {
  const payload = Buffer.from(JSON.stringify({
    uid: user.id, email: user.email, username: user.username || '', iat: Date.now()
  })).toString('base64url');
  return `${payload}.${signPayload(payload)}`;
}

function userForSession(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = signPayload(payload);
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
  if (!data.uid) return null;
  const found = findById(data.uid);
  if (found) return found;
  // User store was wiped (redeploy) but the login token is still valid:
  // restore the account shell so the member stays signed in for good.
  const users = loadUsers();
  if (users.users.some(u => u.id === data.uid)) return null; // raced restore; treat as signed out
  const restored = {
    id: data.uid,
    email: data.email || '',
    username: data.username || '',
    pass: '',
    restored: true,
    created: new Date().toISOString()
  };
  users.users.push(restored);
  saveUsers(users);
  return restored;
}

function destroySession(_token) { /* stateless token — sign-out just clears the cookie */ }

module.exports = {
  hashPassword, verifyPassword, createUser, updateUser, setPassword,
  findByIdentifier, findById, publicUser,
  createSession, userForSession, destroySession
};
