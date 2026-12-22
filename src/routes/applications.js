import { Router } from 'express';
import db from '../db.js';
import { requireAuth, requireRole } from '../utils/auth.js';

const router = Router();

const getJob = db.query('SELECT id, status FROM jobs WHERE id = ?');
const findApplication = db.query('SELECT id FROM applications WHERE job_id = ? AND candidate_id = ?');
const insertApplication = db.query(`
  INSERT INTO applications (job_id, candidate_id, cover_letter)
  VALUES (?, ?, ?)
  RETURNING *
`);

router.post('/api/jobs/:id/apply', requireAuth, requireRole('candidate'), (req, res) => {
  const job = /^\d+$/.test(req.params.id) ? getJob.get(Number(req.params.id)) : null;

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  const coverLetter = req.body?.cover_letter;
  if (typeof coverLetter !== 'string' || coverLetter.trim() === '' || coverLetter.trim().length > 5000) {
    return res.status(400).json({ error: 'cover_letter is required (5000 characters or fewer)' });
  }

  if (job.status !== 'open') {
    return res.status(409).json({ error: 'This job is closed and no longer accepts applications' });
  }

  // the UNIQUE (job_id, candidate_id) rule in the table backs this check up
  if (findApplication.get(job.id, req.user.id)) {
    return res.status(409).json({ error: 'You have already applied to this job' });
  }

  // the candidate is whoever is signed in, never taken from the request body
  const application = insertApplication.get(job.id, req.user.id, coverLetter.trim());

  res.status(201).json(application);
});

// JOIN pulls the job title and company into each row so the candidate sees what they applied for
const listMine = db.query(`
  SELECT a.id, a.job_id, j.title AS job_title, j.company, j.status AS job_status,
         a.cover_letter, a.status, a.created_at
  FROM applications a
  JOIN jobs j ON j.id = a.job_id
  WHERE a.candidate_id = ?
  ORDER BY a.created_at DESC, a.id DESC
`);

router.get('/api/applications/mine', requireAuth, requireRole('candidate'), (req, res) => {
  res.json(listMine.all(req.user.id));
});

export default router;
