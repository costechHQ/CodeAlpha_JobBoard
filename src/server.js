import express from 'express';
import './db.js';

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// a test route to prove the server works
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// start listening only when run directly, so tests can import the app
if (import.meta.main) {
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

export default app;
