import { test, expect, beforeAll, afterAll } from 'bun:test';

let server;
let base;

beforeAll(async () => {
  // set before importing the app: db.js opens a throwaway in-memory database
  process.env.DB_PATH = ':memory:';
  const { default: app } = await import('../src/server.js');
  server = app.listen(0); // 0 = any free port
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});

afterAll(() => server.close());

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
