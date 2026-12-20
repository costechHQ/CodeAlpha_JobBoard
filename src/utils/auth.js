import db from '../db.js';
import { hashToken } from './token.js';

// a session only counts while it has not expired
const findSession = db.query(`
  SELECT u.id, u.name, u.email, u.role, u.created_at
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token_hash = ? AND s.expires_at > ?
`);

// Middleware: reads "Authorization: Bearer <token>" and puts the signed-in user on req.user
export function requireAuth(req, res, next) {
  const [scheme, token] = (req.get('authorization') ?? '').split(' ');

  // missing, wrong, expired or logged-out tokens all get the same answer
  const user = scheme === 'Bearer' && token
    ? findSession.get(hashToken(token), new Date().toISOString())
    : null;

  if (!user) {
    return res.status(401).json({ error: 'Sign in required: send a valid Bearer token' });
  }

  req.user = user;
  req.tokenHash = hashToken(token);
  next();
}

// Middleware factory: use it after requireAuth, e.g. requireRole('employer')
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: `Only ${roles.join(' or ')} accounts can do this` });
    }
    next();
  };
}
