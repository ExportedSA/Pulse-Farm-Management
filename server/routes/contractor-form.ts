// A contractor's own pre-qualification form (build guide P1), opened from the emailed link with no
// sign-in. The link's secret is the only key: it picks the farm and the contractor.
import { Router } from 'express';
import multer from 'multer';
import { ATTACHMENT_TYPES } from '../middleware/upload';
import { MapError } from '../domain/farm-map';
import { formFor, submitForm } from '../domain/contractor-prequal';
import type { UploadedFile } from '../services/fileStorage';

export const contractorFormRouter = Router();

// Documents as PDFs or photos, a field per requirement: file_<requirementId>
const documents = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    const type = file.mimetype.split(';')[0].trim().toLowerCase();
    if (ATTACHMENT_TYPES[type] === 'document' || ATTACHMENT_TYPES[type] === 'photo') cb(null, true);
    else cb(new Error('Upload documents as PDFs or photos'));
  },
  limits: { fileSize: 15 * 1024 * 1024, files: 20, fields: 100 },
}).any();

function fail(res: any, error: unknown) {
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  if (error instanceof Error && /Upload documents|File too large|Too many/.test(error.message)) return res.status(400).json({ error: error.message });
  console.error('Contractor form failed:', error);
  res.status(500).json({ error: 'Something went wrong. Try again.' });
}

contractorFormRouter.get('/:token', async (req, res) => {
  try {
    res.json(await formFor(req.params.token));
  } catch (error) { fail(res, error); }
});

contractorFormRouter.post('/:token', (req, res) => {
  documents(req, res, async (uploadError?: unknown) => {
    if (uploadError) return fail(res, uploadError);
    try {
      const body = req.body ?? {};
      const pick = (prefix: string) => Object.fromEntries(Object.entries(body)
        .filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), String(v ?? '')]));
      const files: Record<string, UploadedFile> = {};
      for (const f of (req.files as Express.Multer.File[] | undefined) ?? []) {
        if (f.fieldname.startsWith('file_')) files[f.fieldname.slice(5)] = { buffer: f.buffer, mimetype: f.mimetype, originalname: f.originalname };
      }
      res.json(await submitForm(req.params.token, {
        contactName: body.contactName, phone: body.phone, address: body.address, taxNumber: body.taxNumber,
        answers: pick('answer_'), expiry: pick('expiry_'), files,
      }));
    } catch (error) { fail(res, error); }
  });
});
