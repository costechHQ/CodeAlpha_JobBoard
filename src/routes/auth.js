import { Router } from 'express';
import db from '../db.js';
import { validateUser } from '../utils/validateUser.js';

const router = Router();

const findByEmail = db.query('SELECT id FROM users WHERE email = ?');
const insertUser = db.query(`
  INSERT INTO users (name, email, password_hash, role)
  VALUES (?, ?, ?, ?)
  RETURNING id, name, email, role, created_at
`);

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

export default router;
