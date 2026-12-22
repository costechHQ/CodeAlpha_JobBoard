import { Router } from 'express';
import db from '../db.js';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { requireAuth, requireRole } from '../utils/auth.js';
import { UPLOAD_DIR, isPdf, readResume, saveResume } from '../utils/resume.js';

const router = Router();

const getJob = db.query('SELECT id, employer_id, status FROM jobs WHERE id = ?');
const findApplication = db.query('SELECT id FROM applications WHERE job_id = ? AND candidate_id = ?');
const insertApplication = db.query(`
  INSERT INTO applications (job_id, candidate_id, cover_letter, resume_file)
  VALUES (?, ?, ?, ?)
  RETURNING id, job_id, candidate_id, cover_letter, status, created_at, resume_file IS NOT NULL AS has_resume
`);

// readResume runs after the role check, so only a signed-in candidate can make the server read an upload.
// Send JSON (no resume) or multipart/form-data with cover_letter and an optional PDF in the field "resume".
router.post('/api/jobs/:id/apply', requireAuth, requireRole('candidate'), readResume, (req, res) => {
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

  // only now, with every other check passed, is the file looked at and saved
  if (req.file && !isPdf(req.file.buffer)) {
    return res.status(400).json({ error: 'The resume must be a PDF file' });
  }
  const resumeFile = req.file ? saveResume(req.file.buffer) : null;

  let application;
  try {
    // the candidate is whoever is signed in, never taken from the request body
    application = insertApplication.get(job.id, req.user.id, coverLetter.trim(), resumeFile);
  } catch (error) {
    // do not leave an orphan file behind if the database refused the row
    if (resumeFile) unlinkSync(join(UPLOAD_DIR, resumeFile));
    throw error;
  }

  res.status(201).json({ ...application, has_resume: application.has_resume === 1 });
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

const listForJob = db.query(`
  SELECT a.id, a.candidate_id, u.name AS candidate_name, u.email AS candidate_email,
         a.cover_letter, a.resume_file IS NOT NULL AS has_resume, a.status, a.created_at
  FROM applications a
  JOIN users u ON u.id = a.candidate_id
  WHERE a.job_id = ?
  ORDER BY a.created_at DESC, a.id DESC
`);

// only the employer who posted the job may see who applied
router.get('/api/jobs/:id/applications', requireAuth, requireRole('employer'), (req, res) => {
  const job = /^\d+$/.test(req.params.id) ? getJob.get(Number(req.params.id)) : null;

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  if (job.employer_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only view applications for jobs you posted' });
  }

  res.json(listForJob.all(job.id).map((row) => ({ ...row, has_resume: row.has_resume === 1 })));
});

const STATUSES = ['reviewed', 'shortlisted', 'rejected'];

// the JOIN gives us the job owner, so one query tells us both "does it exist" and "is it yours"
const getApplication = db.query(`
  SELECT a.id, j.employer_id
  FROM applications a
  JOIN jobs j ON j.id = a.job_id
  WHERE a.id = ?
`);
const setStatus = db.query('UPDATE applications SET status = ? WHERE id = ? RETURNING *');

router.patch('/api/applications/:id', requireAuth, requireRole('employer'), (req, res) => {
  const application = /^\d+$/.test(req.params.id) ? getApplication.get(Number(req.params.id)) : null;

  if (!application) {
    return res.status(404).json({ error: 'Application not found' });
  }
  if (application.employer_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only update applications for jobs you posted' });
  }

  const status = req.body?.status;
  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }

  res.json(setStatus.get(status, application.id));
});

const findResume = db.query(`
  SELECT a.resume_file, j.employer_id
  FROM applications a
  JOIN jobs j ON j.id = a.job_id
  WHERE a.id = ?
`);

// the only way to read a resume: the employer who posted the job, nobody else
router.get('/api/applications/:id/resume', requireAuth, requireRole('employer'), (req, res) => {
  const application = /^\d+$/.test(req.params.id) ? findResume.get(Number(req.params.id)) : null;

  if (!application) {
    return res.status(404).json({ error: 'Application not found' });
  }
  if (application.employer_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only download resumes for jobs you posted' });
  }
  // same 404 whether there never was a file or the file is gone: the client cannot tell the difference
  if (!application.resume_file || !/^[0-9a-f-]{36}\.pdf$/.test(application.resume_file)) {
    return res.status(404).json({ error: 'This application has no resume' });
  }

  let file;
  try {
    file = readFileSync(join(UPLOAD_DIR, application.resume_file));
  } catch {
    return res.status(404).json({ error: 'This application has no resume' });
  }

  res
    .type('application/pdf')
    .set('Content-Disposition', `attachment; filename="resume-${req.params.id}.pdf"`)
    .set('X-Content-Type-Options', 'nosniff')
    .send(file);
});

export default router;
