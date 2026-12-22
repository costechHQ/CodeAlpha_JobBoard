import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import multer from 'multer';

export const MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB

// Resumes live in uploads/ in the project root. It is gitignored and is never
// passed to express.static, so a file can only be read through the checked download route.
// UPLOAD_DIR lets the tests use a throwaway folder.
export const UPLOAD_DIR = process.env.UPLOAD_DIR || join(import.meta.dir, '../../uploads');
mkdirSync(UPLOAD_DIR, { recursive: true });

// keep the file in memory until every check has passed, so a refused application leaves nothing on disk
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RESUME_BYTES, files: 1, fields: 10 },
}).single('resume');

// Middleware: reads an optional "resume" file from a multipart/form-data request.
// A JSON request has no file and passes straight through.
export function readResume(req, res, next) {
  upload(req, res, (err) => {
    if (!err) return next();

    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Resume is too large (5 MB maximum)' });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ error: 'Send the file in a field named "resume", one file only' });
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: 'The upload could not be read' });
    }
    next(err);
  });
}

// A real PDF starts with the bytes "%PDF-". We check the content, because the name and
// the Content-Type header are chosen by the client and can say anything.
export function isPdf(buffer) {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

// Saves the file under a random name and returns that name. The client's file name is never used.
export function saveResume(buffer) {
  const name = `${randomUUID()}.pdf`;
  writeFileSync(join(UPLOAD_DIR, name), buffer, { flag: 'wx' });
  return name;
}
