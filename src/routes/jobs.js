import { Router } from 'express';
import db from '../db.js';
import { requireAuth, requireRole } from '../utils/auth.js';
import { validateJob } from '../utils/validateJob.js';

const router = Router();

const insertJob = db.query(`
  INSERT INTO jobs (employer_id, title, company, location, job_type, description, salary_min, salary_max)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  RETURNING *
`);

// requireAuth checks who you are, requireRole checks you are an employer
router.post('/api/jobs', requireAuth, requireRole('employer'), (req, res) => {
  const body = req.body ?? {};
  const error = validateJob(body);

  if (error) {
    return res.status(400).json({ error });
  }

  const job = insertJob.get(
    req.user.id, // the employer is whoever is signed in, never taken from the request body
    body.title.trim(),
    body.company.trim(),
    body.location.trim(),
    body.job_type,
    body.description.trim(),
    body.salary_min ?? null,
    body.salary_max ?? null,
  );

  res.status(201).json(job);
});

export default router;
