import { Database } from 'bun:sqlite';
import { join } from 'node:path';

// tests set DB_PATH so they never touch the real database
const db = new Database(process.env.DB_PATH || join(import.meta.dir, '../jobboard.db'), { create: true });

// SQLite ignores foreign keys unless this is switched on
db.run('PRAGMA foreign_keys = ON');

// NOCASE makes Ada@x.com and ada@x.com the same account
// password_hash is a scrambled copy of the password, never the password itself
db.run(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('employer', 'candidate')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// we keep a hash of each login token, so a leaked database can't be used to sign in
db.run(`
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employer_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT NOT NULL,
    job_type TEXT NOT NULL CHECK (job_type IN ('full-time', 'part-time', 'contract', 'internship')),
    description TEXT NOT NULL,
    salary_min INTEGER CHECK (salary_min >= 0),
    salary_max INTEGER CHECK (salary_max >= 0),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (salary_min IS NULL OR salary_max IS NULL OR salary_min <= salary_max)
  )
`);

// speeds up the public list of open jobs, newest first
db.run('CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs (status, created_at)');

// one application per candidate per job
db.run(`
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    candidate_id INTEGER NOT NULL REFERENCES users(id),
    cover_letter TEXT NOT NULL,
    resume_file TEXT,
    status TEXT NOT NULL DEFAULT 'submitted'
      CHECK (status IN ('submitted', 'reviewed', 'shortlisted', 'rejected')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (job_id, candidate_id)
  )
`);

// resume_file is the random name of the uploaded PDF (null = no resume).
// CREATE TABLE IF NOT EXISTS does not change a table that already exists, so a database
// made before this column existed gets it added here, once. Existing rows keep resume_file = NULL.
const applicationColumns = db.query('PRAGMA table_info(applications)').all().map((column) => column.name);
if (!applicationColumns.includes('resume_file')) {
  db.run('ALTER TABLE applications ADD COLUMN resume_file TEXT');
}

export default db;
