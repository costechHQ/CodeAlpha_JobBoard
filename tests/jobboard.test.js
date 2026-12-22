import { test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let server;
let base;
let uploadDir;

beforeAll(async () => {
  // set before importing the app: db.js opens a throwaway in-memory database
  process.env.DB_PATH = ':memory:';
  // resumes go to a throwaway folder, never the real uploads/
  uploadDir = mkdtempSync(join(tmpdir(), 'jobboard-test-'));
  process.env.UPLOAD_DIR = uploadDir;
  const { default: app } = await import('../src/server.js');
  server = app.listen(0); // 0 = any free port
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});

afterAll(() => {
  server.close();
  rmSync(uploadDir, { recursive: true, force: true });
});

const send = (method, path, body, token) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

// helpers: each test makes its own users, so tests do not depend on each other
let userCount = 0;
async function signUp(role) {
  const email = `user${++userCount}@example.com`;
  const password = 'password123';
  await send('POST', '/api/auth/register', { name: `User ${userCount}`, email, password, role });
  const login = await (await send('POST', '/api/auth/login', { email, password })).json();
  return { token: login.token, email, password };
}

const jobBody = {
  title: 'Backend Developer',
  company: 'Acme',
  location: 'Lagos',
  job_type: 'full-time',
  description: 'Build APIs with Bun',
};

async function postJob(token, overrides = {}) {
  return (await send('POST', '/api/jobs', { ...jobBody, ...overrides }, token)).json();
}

// ---------- auth ----------

test('register creates an account and never returns the password', async () => {
  const res = await send('POST', '/api/auth/register', {
    name: 'Ada', email: 'ada@example.com', password: 'password123', role: 'candidate',
  });
  const body = await res.json();

  expect(res.status).toBe(201);
  expect(body.email).toBe('ada@example.com');
  expect(body.password).toBeUndefined();
  expect(body.password_hash).toBeUndefined();
});

test('register rejects bad input and duplicate emails', async () => {
  const good = { name: 'Bo', email: 'bo@example.com', password: 'password123', role: 'employer' };

  expect((await send('POST', '/api/auth/register', { ...good, password: 'short' })).status).toBe(400);
  expect((await send('POST', '/api/auth/register', { ...good, role: 'admin' })).status).toBe(400);
  expect((await send('POST', '/api/auth/register', { ...good, email: 'nope' })).status).toBe(400);

  expect((await send('POST', '/api/auth/register', good)).status).toBe(201);
  const dup = await send('POST', '/api/auth/register', { ...good, email: 'BO@example.com' });
  expect(dup.status).toBe(409);
});

test('login returns a token that opens /api/me, and wrong passwords get 401', async () => {
  const { token, email } = await signUp('candidate');

  const me = await send('GET', '/api/me', undefined, token);
  expect(me.status).toBe(200);
  expect((await me.json()).email).toBe(email);

  const bad = await send('POST', '/api/auth/login', { email, password: 'wrong-password' });
  expect(bad.status).toBe(401);
  const unknown = await send('POST', '/api/auth/login', { email: 'ghost@example.com', password: 'password123' });
  expect(unknown.status).toBe(401);
});

test('logout makes the token stop working', async () => {
  const { token } = await signUp('candidate');

  expect((await send('POST', '/api/auth/logout', undefined, token)).status).toBe(204);
  expect((await send('GET', '/api/me', undefined, token)).status).toBe(401);
});

test('protected routes refuse a missing or fake token', async () => {
  expect((await send('GET', '/api/me')).status).toBe(401);
  expect((await send('GET', '/api/me', undefined, 'not-a-real-token')).status).toBe(401);
});

// ---------- jobs ----------

test('an employer can post a job and the owner comes from the token', async () => {
  const { token } = await signUp('employer');
  const res = await send('POST', '/api/jobs', { ...jobBody, employer_id: 999 }, token);
  const job = await res.json();

  expect(res.status).toBe(201);
  expect(job.status).toBe('open');
  expect(job.employer_id).not.toBe(999);
});

test('posting a job needs an employer account and valid fields', async () => {
  const employer = await signUp('employer');
  const candidate = await signUp('candidate');

  expect((await send('POST', '/api/jobs', jobBody)).status).toBe(401);
  expect((await send('POST', '/api/jobs', jobBody, candidate.token)).status).toBe(403);
  expect((await send('POST', '/api/jobs', { ...jobBody, title: '' }, employer.token)).status).toBe(400);
  expect((await send('POST', '/api/jobs', { ...jobBody, job_type: 'forever' }, employer.token)).status).toBe(400);
  expect((await send('POST', '/api/jobs', { ...jobBody, salary_min: 500, salary_max: 100 }, employer.token)).status).toBe(400);
});

test('listing jobs supports search, filters and pages, and view returns 404 when missing', async () => {
  const { token } = await signUp('employer');
  await postJob(token, { title: 'Zebra Wrangler', location: 'Kano', job_type: 'contract', description: 'Stripes' });

  const byText = await (await send('GET', '/api/jobs?q=zebra')).json();
  expect(byText.jobs.length).toBeGreaterThanOrEqual(1);
  expect(byText.jobs.every((j) => /zebra/i.test(j.title + j.description))).toBe(true);

  const byFilters = await (await send('GET', '/api/jobs?location=kano&type=contract')).json();
  expect(byFilters.jobs.some((j) => j.title === 'Zebra Wrangler')).toBe(true);

  expect((await send('GET', '/api/jobs?type=bad')).status).toBe(400);
  expect((await send('GET', '/api/jobs?page=0')).status).toBe(400);

  // huge or odd page numbers must be a clear 400, never a 500
  for (const page of ['1e30', '10001', '9007199254740991', '1.5', '-1', 'abc']) {
    const res = await send('GET', `/api/jobs?page=${page}`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('page must be');
  }
  expect((await send('GET', '/api/jobs?page=10000')).status).toBe(200);

  expect((await send('GET', '/api/jobs/999999')).status).toBe(404);
  expect((await send('GET', '/api/jobs/abc')).status).toBe(404);
});

test('only the owner can edit a job, and closing hides it from the list', async () => {
  const owner = await signUp('employer');
  const other = await signUp('employer');
  const job = await postJob(owner.token, { title: 'Quokka Keeper' });

  const edit = await send('PATCH', `/api/jobs/${job.id}`, { title: 'Senior Quokka Keeper' }, owner.token);
  expect((await edit.json()).title).toBe('Senior Quokka Keeper');

  expect((await send('PATCH', `/api/jobs/${job.id}`, { title: 'Hacked' }, other.token)).status).toBe(403);
  expect((await send('PATCH', `/api/jobs/${job.id}`, { status: 'gone' }, owner.token)).status).toBe(400);

  await send('PATCH', `/api/jobs/${job.id}`, { status: 'closed' }, owner.token);
  const list = await (await send('GET', '/api/jobs?q=quokka')).json();
  expect(list.jobs.length).toBe(0);
  expect((await send('GET', `/api/jobs/${job.id}`)).status).toBe(200);
});

// ---------- applications ----------

test('a candidate can apply once, but not twice, and not to a closed job', async () => {
  const employer = await signUp('employer');
  const candidate = await signUp('candidate');
  const job = await postJob(employer.token);

  const apply = await send('POST', `/api/jobs/${job.id}/apply`, { cover_letter: 'Hire me' }, candidate.token);
  expect(apply.status).toBe(201);
  expect((await apply.json()).status).toBe('submitted');

  expect((await send('POST', `/api/jobs/${job.id}/apply`, { cover_letter: 'Again' }, candidate.token)).status).toBe(409);
  expect((await send('POST', `/api/jobs/${job.id}/apply`, {}, (await signUp('candidate')).token)).status).toBe(400);
  expect((await send('POST', `/api/jobs/${job.id}/apply`, { cover_letter: 'x' }, employer.token)).status).toBe(403);
  expect((await send('POST', '/api/jobs/999999/apply', { cover_letter: 'x' }, candidate.token)).status).toBe(404);

  await send('PATCH', `/api/jobs/${job.id}`, { status: 'closed' }, employer.token);
  const late = await send('POST', `/api/jobs/${job.id}/apply`, { cover_letter: 'Late' }, (await signUp('candidate')).token);
  expect(late.status).toBe(409);
});

test('candidates only see their own applications', async () => {
  const employer = await signUp('employer');
  const a = await signUp('candidate');
  const b = await signUp('candidate');
  const job = await postJob(employer.token, { title: 'Okapi Handler' });
  await send('POST', `/api/jobs/${job.id}/apply`, { cover_letter: 'Me' }, a.token);

  const mineA = await (await send('GET', '/api/applications/mine', undefined, a.token)).json();
  const mineB = await (await send('GET', '/api/applications/mine', undefined, b.token)).json();

  expect(mineA.length).toBe(1);
  expect(mineA[0].job_title).toBe('Okapi Handler');
  expect(mineB.length).toBe(0);
  expect((await send('GET', '/api/applications/mine', undefined, employer.token)).status).toBe(403);
});

test('an employer reviews applicants of their own job only', async () => {
  const owner = await signUp('employer');
  const other = await signUp('employer');
  const candidate = await signUp('candidate');
  const job = await postJob(owner.token);
  const application = await (
    await send('POST', `/api/jobs/${job.id}/apply`, { cover_letter: 'Pick me' }, candidate.token)
  ).json();

  const list = await send('GET', `/api/jobs/${job.id}/applications`, undefined, owner.token);
  const applicants = await list.json();
  expect(list.status).toBe(200);
  expect(applicants.length).toBe(1);
  expect(applicants[0].candidate_email).toBe(candidate.email);

  expect((await send('GET', `/api/jobs/${job.id}/applications`, undefined, other.token)).status).toBe(403);
  expect((await send('GET', `/api/jobs/${job.id}/applications`, undefined, candidate.token)).status).toBe(403);

  const path = `/api/applications/${application.id}`;
  const update = await send('PATCH', path, { status: 'shortlisted' }, owner.token);
  expect((await update.json()).status).toBe('shortlisted');

  expect((await send('PATCH', path, { status: 'hired' }, owner.token)).status).toBe(400);
  expect((await send('PATCH', path, { status: 'rejected' }, other.token)).status).toBe(403);
  expect((await send('PATCH', '/api/applications/999999', { status: 'reviewed' }, owner.token)).status).toBe(404);

  const mine = await (await send('GET', '/api/applications/mine', undefined, candidate.token)).json();
  expect(mine[0].status).toBe('shortlisted');
});

// ---------- resumes ----------

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

// multipart/form-data request: a cover letter plus an optional file in the "resume" field
function applyWithFile(jobId, token, { file, filename = 'cv.pdf', type = 'application/pdf', field = 'resume' } = {}) {
  const form = new FormData();
  form.append('cover_letter', 'Please read my resume');
  if (file) form.append(field, new Blob([file], { type }), filename);
  return fetch(`${base}/api/jobs/${jobId}/apply`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

const download = (applicationId, token) => send('GET', `/api/applications/${applicationId}/resume`, undefined, token);

test('a candidate can apply with a PDF, stored under a random name', async () => {
  const employer = await signUp('employer');
  const candidate = await signUp('candidate');
  const job = await postJob(employer.token);
  const filesBefore = readdirSync(uploadDir);

  const res = await applyWithFile(job.id, candidate.token, { file: PDF_BYTES, filename: 'my-secret-cv.pdf' });
  const application = await res.json();

  expect(res.status).toBe(201);
  expect(application.has_resume).toBe(true);
  expect(application.resume_file).toBeUndefined(); // the stored name is never shown

  const saved = readdirSync(uploadDir).filter((name) => !filesBefore.includes(name));
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatch(/^[0-9a-f-]{36}\.pdf$/);
  expect(saved[0]).not.toContain('secret');

  // the uploads folder is not reachable as a public URL
  expect((await send('GET', `/uploads/${saved[0]}`)).status).toBe(404);
  expect((await send('GET', `/${saved[0]}`)).status).toBe(404);
});

test('applying without a file still works', async () => {
  const employer = await signUp('employer');
  const job = await postJob(employer.token);

  const json = await send('POST', `/api/jobs/${job.id}/apply`, { cover_letter: 'No file' }, (await signUp('candidate')).token);
  expect(json.status).toBe(201);
  expect((await json.json()).has_resume).toBe(false);

  const form = await applyWithFile(job.id, (await signUp('candidate')).token);
  expect(form.status).toBe(201);
  expect((await form.json()).has_resume).toBe(false);
});

test('files that are not real PDFs are refused, whatever their name or type says', async () => {
  const employer = await signUp('employer');
  const candidate = await signUp('candidate');
  const job = await postJob(employer.token);
  const filesBefore = readdirSync(uploadDir).length;

  const text = new TextEncoder().encode('just some text');
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  for (const file of [text, png]) {
    const res = await applyWithFile(job.id, candidate.token, { file, filename: 'resume.pdf', type: 'application/pdf' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('PDF');
  }

  // a wrong field name and a second file are refused too
  expect((await applyWithFile(job.id, candidate.token, { file: PDF_BYTES, field: 'cv' })).status).toBe(400);

  // nothing was saved, and the candidate can still apply properly afterwards
  expect(readdirSync(uploadDir).length).toBe(filesBefore);
  expect((await applyWithFile(job.id, candidate.token, { file: PDF_BYTES })).status).toBe(201);
});

test('a file over 5 MB is refused with 413 and nothing is saved', async () => {
  const employer = await signUp('employer');
  const candidate = await signUp('candidate');
  const job = await postJob(employer.token);
  const filesBefore = readdirSync(uploadDir).length;

  const big = new Uint8Array(5 * 1024 * 1024 + 1);
  big.set(PDF_BYTES); // starts like a PDF, but is too big
  const res = await applyWithFile(job.id, candidate.token, { file: big });

  expect(res.status).toBe(413);
  expect((await res.json()).error).toContain('5 MB');
  expect(readdirSync(uploadDir).length).toBe(filesBefore);
});

test('only the employer who owns the job can download a resume', async () => {
  const owner = await signUp('employer');
  const other = await signUp('employer');
  const candidate = await signUp('candidate');
  const job = await postJob(owner.token);
  const withFile = await (await applyWithFile(job.id, candidate.token, { file: PDF_BYTES })).json();
  const withoutFile = await (await applyWithFile(job.id, (await signUp('candidate')).token)).json();

  const ok = await download(withFile.id, owner.token);
  expect(ok.status).toBe(200);
  expect(ok.headers.get('content-type')).toContain('application/pdf');
  expect(ok.headers.get('content-disposition')).toContain('attachment');
  expect(new Uint8Array(await ok.arrayBuffer())).toEqual(PDF_BYTES);

  expect((await download(withFile.id, other.token)).status).toBe(403); // another employer
  expect((await download(withFile.id, candidate.token)).status).toBe(403); // even the applicant
  expect((await download(withFile.id)).status).toBe(401);
  expect((await download(withoutFile.id, owner.token)).status).toBe(404);
  expect((await download(999999, owner.token)).status).toBe(404);

  // the applicant list tells the owner who attached a file
  const list = await (await send('GET', `/api/jobs/${job.id}/applications`, undefined, owner.token)).json();
  expect(list.find((a) => a.id === withFile.id).has_resume).toBe(true);
  expect(list.find((a) => a.id === withoutFile.id).has_resume).toBe(false);
});
