import { Router } from 'express';
import db from '../db.js';
import { requireAuth } from '../utils/auth.js';
import { hashToken, newToken, SESSION_DAYS } from '../utils/token.js';
import { validateUser } from '../utils/validateUser.js';

const router = Router();

const findByEmail = db.query('SELECT id FROM users WHERE email = ?');
const insertUser = db.query(`
  INSERT INTO users (name, email, password_hash, role)
  VALUES (?, ?, ?, ?)
  RETURNING id, name, email, role, created_at
`);

const findLoginUser = db.query('SELECT id, name, email, role, password_hash FROM users WHERE email = ?');
// logging out means ending the session now: the row stays, but it counts as expired
const endSession = db.query('UPDATE sessions SET expires_at = ? WHERE token_hash = ?');
const insertSession = db.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');

// Checked when the email is unknown, so "no such user" takes as long as "wrong password"
// and the response time doesn't reveal which emails have accounts
const DUMMY_HASH = await Bun.password.hash('not-a-real-password');

router.post('/api/auth/register', async (req, res) => {
  const body = req.body ?? {};
  const error = validateUser(body);

  if (error) {
    return res.status(400).json({ error });
  }

  const email = body.email.trim().toLowerCase();

  // Bun.password scrambles the password with argon2id and a random salt.
  // The hash is slow on purpose, so guessing passwords is slow too.
  const passwordHash = await Bun.password.hash(body.password);

  // no await between this check and the insert, so two sign-ups can't both pass it
  if (findByEmail.get(email)) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }

  const user = insertUser.get(body.name.trim(), email, passwordHash, body.role);

  // password_hash is not in the RETURNING list, so it never leaves the server
  res.status(201).json(user);
});

router.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body ?? {};

  if (typeof email !== 'string' || typeof password !== 'string' || email === '' || password === '') {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const user = findLoginUser.get(email.trim().toLowerCase());
  const passwordOk = await Bun.password.verify(password, user ? user.password_hash : DUMMY_HASH);

  // the same message for an unknown email and a wrong password
  if (!user || !passwordOk) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  insertSession.run(hashToken(token), user.id, expiresAt);

  res.json({
    token,
    expires_at: expiresAt,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
});

router.post('/api/auth/logout', requireAuth, (req, res) => {
  endSession.run(new Date().toISOString(), req.tokenHash);
  res.status(204).end();
});

router.get('/api/me', requireAuth, (req, res) => {
  res.json(req.user);
});

export default router;
