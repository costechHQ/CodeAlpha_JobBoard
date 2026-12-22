import { Router } from 'express';
import db from '../db.js';
import { requireAuth, requireRole } from '../utils/auth.js';
import { validateJob, JOB_TYPES } from '../utils/validateJob.js';

const router = Router();
const PER_PAGE = 10;
const MAX_PAGE = 10000; // keeps (page - 1) * PER_PAGE well inside what SQLite can handle
const EDITABLE = ['title', 'company', 'location', 'job_type', 'description', 'salary_min', 'salary_max'];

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

// Optional filters: "? IS NULL OR col = ?" means a filter that is not sent matches every row
const listJobs = db.query(`
  SELECT * FROM jobs
  WHERE status = 'open'
    AND (? IS NULL OR title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
    AND (? IS NULL OR location LIKE ? ESCAPE '\\')
    AND (? IS NULL OR job_type = ?)
  ORDER BY created_at DESC, id DESC
  LIMIT ? OFFSET ?
`);

const countJobs = db.query(`
  SELECT COUNT(*) AS total FROM jobs
  WHERE status = 'open'
    AND (? IS NULL OR title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
    AND (? IS NULL OR location LIKE ? ESCAPE '\\')
    AND (? IS NULL OR job_type = ?)
`);

const getJob = db.query('SELECT * FROM jobs WHERE id = ?');

// turn user text into a safe LIKE pattern: escape % and _ so they match literally
const like = (text) => (text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null);

const asText = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

router.get('/api/jobs', (req, res) => {
  const q = like(asText(req.query.q));
  const location = like(asText(req.query.location));
  const type = asText(req.query.type);
  const page = req.query.page === undefined ? 1 : Number(req.query.page);

  if (type !== null && !JOB_TYPES.includes(type)) {
    return res.status(400).json({ error: `type must be one of: ${JOB_TYPES.join(', ')}` });
  }
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) {
    return res.status(400).json({ error: `page must be a whole number from 1 to ${MAX_PAGE}` });
  }

  const filters = [q, q, q, location, location, type, type];
  const { total } = countJobs.get(...filters);
  const jobs = listJobs.all(...filters, PER_PAGE, (page - 1) * PER_PAGE);

  res.json({ page, per_page: PER_PAGE, total, jobs });
});

router.get('/api/jobs/:id', (req, res) => {
  const job = /^\d+$/.test(req.params.id) ? getJob.get(Number(req.params.id)) : null;

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.json(job);
});

const updateJob = db.query(`
  UPDATE jobs
  SET title = ?, company = ?, location = ?, job_type = ?, description = ?,
      salary_min = ?, salary_max = ?, status = ?
  WHERE id = ?
  RETURNING *
`);

// Edit a job, or close it with {"status":"closed"}. Only the employer who posted it may do this.
router.patch('/api/jobs/:id', requireAuth, requireRole('employer'), (req, res) => {
  const job = /^\d+$/.test(req.params.id) ? getJob.get(Number(req.params.id)) : null;

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  if (job.employer_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only change jobs you posted' });
  }

  const body = req.body ?? {};
  const status = body.status ?? job.status;

  if (!['open', 'closed'].includes(status)) {
    return res.status(400).json({ error: 'status must be one of: open, closed' });
  }

  // start from the saved job, then overwrite only the fields that were sent
  const merged = { ...job };
  for (const field of EDITABLE) {
    if (field in body) merged[field] = body[field];
  }

  const error = validateJob(merged);
  if (error) {
    return res.status(400).json({ error });
  }

  const updated = updateJob.get(
    merged.title.trim(),
    merged.company.trim(),
    merged.location.trim(),
    merged.job_type,
    merged.description.trim(),
    merged.salary_min ?? null,
    merged.salary_max ?? null,
    status,
    job.id,
  );

  res.json(updated);
});

export default router;
