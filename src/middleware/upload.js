import multer from 'multer';
import { env } from '../config/env.js';
import { ALLOWED_IMAGE_MIMES, computeFileHash } from '../lib/aiReferee.js';

const memoryStorage = multer.memoryStorage();

function imageOnlyFilter(_req, file, cb) {
  if (!ALLOWED_IMAGE_MIMES.has((file.mimetype || '').toLowerCase())) {
    return cb(new Error('Only image files (PNG, JPEG, WEBP) are allowed. Videos and other files are rejected.'));
  }
  return cb(null, true);
}

// Enforces strictly ONE image upload per request (no arrays, no videos)
export const singleImageUpload = multer({
  storage: memoryStorage,
  limits: {
    fileSize: env.maxUploadBytes,
    files: 1,
  },
  fileFilter: imageOnlyFilter,
}).single('image');

export function attachUploadHash(req, res, next) {
  if (!req.file || !req.file.buffer) {
    return res.status(400).json({ error: 'Exactly one image file is required.' });
  }
  req.fileHash = computeFileHash(req.file.buffer);
  return next();
}
