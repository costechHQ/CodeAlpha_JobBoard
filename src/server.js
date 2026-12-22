import express from 'express';
import './db.js';
import authRouter from './routes/auth.js';
import jobsRouter from './routes/jobs.js';
import applicationsRouter from './routes/applications.js';

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// a test route to prove the server works
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use(authRouter);
app.use(jobsRouter);
app.use(applicationsRouter);

// express.json() throws on a malformed body: answer with JSON instead of an HTML error page
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body must be valid JSON' });
  }
  next(err);
});

// start listening only when run directly, so tests can import the app
if (import.meta.main) {
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

export default app;
