'use strict';
/*
 * Member accounts for MAD DOPE RECORD POOL.
 * - Sign-up: email + password (username / DJ name optional, editable later).
 * - Sign-in: ONE field accepting email OR username. Matching is
 *   CASE SENSITIVE for both the identifier and the password, and the
 *   forms say so plainly.
 * - Passwords: Node scrypt with a per-user random salt. Never stored plain.
 * - Sessions: random tokens in data/sessions.json, httpOnly cookie.
 */
const crypto = require('crypto');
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

/* Case-sensitive on purpose — do NOT lowercase anything here. */
function findByIdentifier(identifier) {
  const { users } = loadUsers();
  return users.find(u => u.email === identifier || u.username === identifier) || null;
}
function findById(id) {
  const { users } = loadUsers();
  return users.find(u => u.id === id) || null;
}

function createUser({ email, password, username }) {
  const data = loadUsers();
  if (data.users.some(u => u.email === email)) {
    return { error: 'An account with that email already exists.' };
  }
  const name = (username || '').trim();
  if (name && data.users.some(u => u.username === name)) {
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
    if (name && data.users.some(u => u.id !== id && u.username === name)) {
      return { error: 'That DJ name is already taken.' };
    }
    user.username = name;
  }
  saveUsers(data);
  return { user };
}

/* --- sessions --- */
function loadSessions() { return store.load('sessions.json', { sessions: {} }); }

function createSession(userId) {
  const data = loadSessions();
  const token = crypto.randomBytes(32).toString('hex');
  data.sessions[token] = { userId, created: Date.now() };
  store.save('sessions.json', data);
  return token;
}

function userForSession(token) {
  if (!token) return null;
  const data = loadSessions();
  const s = data.sessions[token];
  if (!s) return null;
  // 30-day sessions
  if (Date.now() - s.created > 30 * 24 * 3600 * 1000) {
    delete data.sessions[token];
    store.save('sessions.json', data);
    return null;
  }
  return findById(s.userId);
}

function destroySession(token) {
  const data = loadSessions();
  if (data.sessions[token]) {
    delete data.sessions[token];
    store.save('sessions.json', data);
  }
}

module.exports = {
  hashPassword, verifyPassword, createUser, updateUser,
  findByIdentifier, findById, publicUser,
  createSession, userForSession, destroySession
};
