# Job Board API

A small REST API for a job board. Employers sign up and post jobs. Candidates sign up, browse and search jobs, and apply with a cover letter. Employers review the applicants for their own jobs and mark each one as reviewed, shortlisted or rejected.

Built for the CodeAlpha Backend Development internship (Task 4).

## Features

- Accounts with two roles: `employer` and `candidate`
- Passwords hashed with argon2id; sign-in with a Bearer token that expires after 7 days
- Public job list with search, filters and paging
- Employers can post, edit and close their own jobs
- Candidates can apply once per job, optionally attach a PDF resume, and track their applications
- Employers see the applicants for their own jobs only, download their resumes, and update each application's status
- Nothing in the API deletes data: logout expires a session and closing a job hides it

## Tech stack

- [Bun](https://bun.sh) runtime and test runner
- Express 5 (ES modules)
- SQLite through `bun:sqlite` (no ORM; every query uses `?` placeholders)

## Setup

```bash
bun install
bun run dev
```

The server starts at `http://localhost:3000`. Use `PORT=4000 bun run dev` for another port. The database file `jobboard.db` is created in the project root on first run and is ignored by git.

Run the tests (they use a throwaway in-memory database):

```bash
bun test
```

## Using the API

Requests and responses are JSON, except applying with a resume (a form upload) and downloading one (a PDF file). Protected endpoints need the header `Authorization: Bearer <token>`, where the token comes from login. The examples below are for Git Bash.

### Errors

| Status | Meaning |
| --- | --- |
| 400 | Invalid input, for example `{"error":"title is required (150 characters or fewer)"}` |
| 401 | Missing, invalid or expired token |
| 403 | Signed in, but the wrong role or not your job |
| 404 | Job, application or resume not found |
| 409 | Duplicate email, duplicate application, or the job is closed |
| 413 | Resume is larger than 5 MB |

## Endpoints

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/health` | anyone | Check the server is running |
| POST | `/api/auth/register` | anyone | Create an account |
| POST | `/api/auth/login` | anyone | Get a token |
| POST | `/api/auth/logout` | signed in | End the current session |
| GET | `/api/me` | signed in | Show the current user |
| GET | `/api/jobs` | anyone | List open jobs (search, filters, paging) |
| GET | `/api/jobs/:id` | anyone | View one job |
| POST | `/api/jobs` | employer | Post a job |
| PATCH | `/api/jobs/:id` | owning employer | Edit or close a job |
| POST | `/api/jobs/:id/apply` | candidate | Apply to an open job, with an optional PDF resume |
| GET | `/api/applications/mine` | candidate | List my applications |
| GET | `/api/jobs/:id/applications` | owning employer | List applicants for a job |
| GET | `/api/applications/:id/resume` | owning employer | Download an applicant's PDF resume |
| PATCH | `/api/applications/:id` | owning employer | Set an application's status |

### Register

`role` is `employer` or `candidate`. The password must be 8 to 128 characters.

```bash
curl -X POST http://localhost:3000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Acme Hiring","email":"hr@acme.com","password":"password123","role":"employer"}'
```

```json
{"id":1,"name":"Acme Hiring","email":"hr@acme.com","role":"employer","created_at":"2026-12-22 08:16:06"}
```

### Login

Wrong email and wrong password give the same `401` message, so the API does not reveal which emails exist.

```bash
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"hr@acme.com","password":"password123"}'
```

```json
{"token":"cs9fPJulEW5ZZ6E8D8s2_2Ju6wQqqIiF3Y3lznxAa2c","expires_at":"2026-12-29T08:16:06.633Z","user":{"id":1,"name":"Acme Hiring","email":"hr@acme.com","role":"employer"}}
```

Save the token in a variable for the next examples:

```bash
TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"hr@acme.com","password":"password123"}' | sed 's/.*"token":"\([^"]*\)".*/\1/')
```

### Current user and logout

```bash
curl http://localhost:3000/api/me -H "Authorization: Bearer $TOKEN"
```

```json
{"id":2,"name":"Ada Obi","email":"ada@example.com","role":"candidate","created_at":"2026-12-22 08:16:06"}
```

```bash
curl -X POST http://localhost:3000/api/auth/logout -H "Authorization: Bearer $TOKEN"
```

Returns `204` with no body. The token stops working straight away.

### Post a job (employer)

Required: `title`, `company`, `location`, `description` and `job_type` (`full-time`, `part-time`, `contract` or `internship`). `salary_min` and `salary_max` are optional whole numbers, and the minimum cannot be more than the maximum. The job always belongs to the signed-in employer.

```bash
curl -X POST http://localhost:3000/api/jobs \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Backend Developer","company":"Acme","location":"Lagos","job_type":"full-time","description":"Build APIs with Bun","salary_min":300000,"salary_max":500000}'
```

```json
{"id":1,"employer_id":1,"title":"Backend Developer","company":"Acme","location":"Lagos","job_type":"full-time","description":"Build APIs with Bun","salary_min":300000,"salary_max":500000,"status":"open","created_at":"2026-12-22 08:16:07"}
```

### List and search jobs

Only open jobs are listed, newest first, 10 per page. All query parameters are optional and can be combined:

| Parameter | Meaning |
| --- | --- |
| `q` | Text found in the title or description |
| `location` | Text found in the location |
| `type` | Exact job type |
| `page` | Page number from 1 to 10000 (default 1) |

```bash
curl "http://localhost:3000/api/jobs?q=backend&location=lagos&type=full-time&page=1"
```

```json
{"page":1,"per_page":10,"total":1,"jobs":[{"id":1,"employer_id":1,"title":"Backend Developer","company":"Acme","location":"Lagos","job_type":"full-time","description":"Build APIs with Bun","salary_min":300000,"salary_max":500000,"status":"open","created_at":"2026-12-22 08:16:07"}]}
```

A bad `type` or a `page` that is not a whole number from 1 to 10000 returns `400`, for example `{"error":"page must be a whole number from 1 to 10000"}`.

### View a job

A closed job can still be viewed by its id.

```bash
curl http://localhost:3000/api/jobs/1
```

### Edit or close a job (owning employer)

Send only the fields to change. Send `"salary_min":null,"salary_max":null` to remove the salary. `"status":"closed"` takes the job off the public list and stops new applications; `"status":"open"` reopens it. Another employer's job returns `403`.

```bash
curl -X PATCH http://localhost:3000/api/jobs/1 \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Senior Backend Developer"}'
```

```json
{"id":1,"employer_id":1,"title":"Senior Backend Developer","company":"Acme","location":"Lagos","job_type":"full-time","description":"Build APIs with Bun","salary_min":300000,"salary_max":500000,"status":"open","created_at":"2026-12-22 08:16:07"}
```

### Apply to a job (candidate)

`cover_letter` is required (up to 5000 characters). Applying twice to the same job, or to a closed job, returns `409`. The response has `"has_resume"` to show whether a file was attached.

Without a resume, send JSON:

```bash
curl -X POST http://localhost:3000/api/jobs/1/apply \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $CANDIDATE_TOKEN" \
  -d '{"cover_letter":"I have built three APIs with Bun."}'
```

```json
{"id":1,"job_id":1,"candidate_id":2,"cover_letter":"I have built three APIs with Bun.","status":"submitted","created_at":"2026-12-22 08:16:07","has_resume":false}
```

With a resume, send a form upload (`curl -F`) with the PDF in a field named `resume`:

```bash
curl -X POST http://localhost:3000/api/jobs/1/apply \
  -H "Authorization: Bearer $CANDIDATE_TOKEN" \
  -F "cover_letter=I have built three APIs with Bun." \
  -F "resume=@cv.pdf"
```

```json
{"id":1,"job_id":1,"candidate_id":2,"cover_letter":"I have built three APIs with Bun.","status":"submitted","created_at":"2026-12-22 08:16:07","has_resume":true}
```

Resume rules:

- It must be a real PDF (the file's content is checked, not its name) and at most 5 MB.
- A file that is not a PDF returns `400` `{"error":"The resume must be a PDF file"}`. A file over 5 MB returns `413` `{"error":"Resume is too large (5 MB maximum)"}`. A refused application saves nothing.
- Files are saved in the `uploads/` folder under a random name, never the name you sent. The folder is ignored by git and is not served publicly.

### My applications (candidate)

```bash
curl http://localhost:3000/api/applications/mine -H "Authorization: Bearer $CANDIDATE_TOKEN"
```

```json
[{"id":1,"job_id":1,"job_title":"Senior Backend Developer","company":"Acme","job_status":"open","cover_letter":"I have built three APIs with Bun.","status":"submitted","created_at":"2026-12-22 08:16:07"}]
```

### Applicants for a job (owning employer)

```bash
curl http://localhost:3000/api/jobs/1/applications -H "Authorization: Bearer $TOKEN"
```

```json
[{"id":1,"candidate_id":2,"candidate_name":"Ada Obi","candidate_email":"ada@example.com","cover_letter":"I have built three APIs with Bun.","has_resume":true,"status":"submitted","created_at":"2026-12-22 08:16:07"}]
```

`has_resume` shows which applicants attached a file.

### Download a resume (owning employer)

Only the employer who posted the job can download the resume. Any other employer, and every candidate, gets `403`. An application with no resume gets `404`.

```bash
curl http://localhost:3000/api/applications/1/resume \
  -H "Authorization: Bearer $TOKEN" \
  -o resume.pdf
```

The response is the PDF file itself (`Content-Type: application/pdf`, sent as an attachment), saved here as `resume.pdf`.

### Update an application's status (owning employer)

`status` must be `reviewed`, `shortlisted` or `rejected`. The candidate sees the new status in their list.

```bash
curl -X PATCH http://localhost:3000/api/applications/1 \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"status":"shortlisted"}'
```

```json
{"id":1,"job_id":1,"candidate_id":2,"cover_letter":"I have built three APIs with Bun.","status":"shortlisted","created_at":"2026-12-22 08:16:07"}
```

## Project layout

```
src/
  server.js          Express app and error handling
  db.js              SQLite connection and tables
  routes/            auth.js, jobs.js, applications.js
  utils/             auth middleware, token helpers, resume upload, validation
tests/
  jobboard.test.js   bun test suite
```

## Not included

Password reset, email verification and a web page.
