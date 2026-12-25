// Add a session's documents (e.g. the EXCERPTS of a regular session) to the database: creates the records
// that are missing, fills in empty fields of the ones that exist, and attaches each file.
// Plain JS, so it runs inside the backend container (mongoose is there).
//
//   node add-session-docs.js <package-dir>            dry run: says what it would do
//   node add-session-docs.js <package-dir> --apply    writes
//
// <package-dir> holds manifest.json and the files it names. manifest.json is a list of
//   { documentType, year, documentNumber, file, fields: { title, sponsor, dateAdopted, ... },
//     replaceStatusIf?: "regex" }
// Matching is by type + year + number. An existing field that has a value is kept, except `status` when
// it matches replaceStatusIf (e.g. "Pending ..." on an ordinance the excerpt shows was enacted).
// A file is attached as the main document when the record has none, otherwise as a supporting document;
// a file the record already has (same original name) is skipped. Files are copied into FILE_STORAGE_PATH
// the way uploads are (<uuid>-<name>), and queued for text extraction (picked up on the next restart).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const DB = process.env.DATABASE_URL || 'mongodb://localhost:27017/legislative_tracking';
const STORAGE = path.resolve(process.env.FILE_STORAGE_PATH || 'storage');
const DATE_FIELDS = ['dateAdopted', 'dateEnacted', 'dateApprovedByLCE', 'dateEnactedApprovedBySP'];
const MIME = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

(async () => {
  const dir = process.argv[2];
  const apply = process.argv.includes('--apply');
  if (!dir) { console.log('Usage: node add-session-docs.js <package-dir> [--apply]'); process.exit(1); }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));

  // Check everything before touching the database.
  const problems = [];
  for (const e of manifest) {
    if (!e.documentType || !e.year || !e.documentNumber) problems.push(`entry without type/year/number: ${JSON.stringify(e).slice(0, 80)}`);
    if (e.file && !fs.existsSync(path.join(dir, e.file))) problems.push(`file not in package: ${e.file}`);
  }
  if (!fs.existsSync(STORAGE)) problems.push(`storage folder not found: ${STORAGE}`);
  if (problems.length) { console.log('Nothing done:\n  ' + problems.join('\n  ')); process.exit(1); }

  await mongoose.connect(DB);
  const db = mongoose.connection.db;
  const L = db.collection('legislativedocuments');
  const F = db.collection('documentfiles');
  const admin = await db.collection('users').findOne({ role: 'ADMIN' });
  if (!admin) throw new Error('No ADMIN user found');

  const out = { created: [], filled: [], unchanged: [], attached: [], skippedFile: [] };
  for (const e of manifest) {
    const key = `${e.documentType} ${e.documentNumber}`;
    const fields = { ...(e.fields || {}) };
    for (const f of DATE_FIELDS) if (fields[f]) fields[f] = new Date(fields[f]);

    let doc = await L.findOne({ documentType: e.documentType, year: e.year, documentNumber: e.documentNumber });
    if (!doc) {
      const now = new Date();
      doc = {
        _id: new mongoose.Types.ObjectId(),
        documentType: e.documentType, documentNumber: e.documentNumber, year: e.year,
        title: null, classification: null, status: null, remarks: null,
        dateEnacted: null, dateAdopted: null, dateApprovedByLCE: null, dateEnactedApprovedBySP: null,
        author: null, sponsor: null, proponent: null, committee: null, pdpPillar: null, barangay: null,
        spResolutionNumber: null, sector: null, onlineLink: null, documents: [], stage: null,
        isPublic: false, approvalStatus: 'APPROVED', rejectionReason: null, reviewedBy: null, reviewedAt: null,
        createdBy: admin._id, updatedBy: null, stageHistory: [],
        ...fields, createdAt: now, updatedAt: now, __v: 0,
      };
      if (apply) await L.insertOne(doc);
      out.created.push(`${key} — ${String(fields.title || '').slice(0, 70)}`);
    } else {
      const set = {};
      for (const [k, v] of Object.entries(fields)) {
        if (isEmpty(v)) continue;
        if (isEmpty(doc[k])) set[k] = v;
        else if (k === 'status' && e.replaceStatusIf && new RegExp(e.replaceStatusIf, 'i').test(doc[k]) && doc[k] !== v) set[k] = v;
      }
      if (Object.keys(set).length) {
        if (apply) await L.updateOne({ _id: doc._id }, { $set: { ...set, updatedAt: new Date() } });
        out.filled.push(`${key}: ` + Object.entries(set).map(([k, v]) =>
          k === 'status' && doc.status ? `status "${doc.status}" -> "${v}"` : `${k}${k === 'title' ? '' : ` = ${v instanceof Date ? v.toISOString().slice(0, 10) : v}`}`).join(', '));
      } else out.unchanged.push(key);
    }

    if (!e.file) continue;
    const existing = await F.find({ legislativeDocumentId: doc._id }).toArray();
    if (existing.some((f) => f.originalFileName === e.file)) { out.skippedFile.push(`${key}: ${e.file} (already attached)`); continue; }
    const category = existing.some((f) => f.documentCategory === 'MAIN_DOCUMENT') ? 'SUPPORTING_DOCUMENT' : 'MAIN_DOCUMENT';
    const src = path.join(dir, e.file);
    const storedName = `${crypto.randomUUID()}-${e.file}`;
    const size = fs.statSync(src).size;
    if (apply) {
      fs.copyFileSync(src, path.join(STORAGE, storedName), fs.constants.COPYFILE_EXCL);
      const fileId = new mongoose.Types.ObjectId();
      await F.insertOne({
        _id: fileId, legislativeDocumentId: doc._id, fileName: storedName, originalFileName: e.file,
        mimeType: MIME[path.extname(e.file).toLowerCase()] || 'application/octet-stream', fileSize: size,
        storagePath: storedName, fileUrl: `/api/documents/file/${storedName}`, documentCategory: category,
        isPublic: category === 'MAIN_DOCUMENT', extractedText: '', textStatus: 'PENDING',
        uploadedBy: admin._id, createdAt: new Date(), __v: 0,
      });
      await L.updateOne({ _id: doc._id }, { $push: { documents: fileId } });
    }
    out.attached.push(`${key}: ${e.file} (${category === 'MAIN_DOCUMENT' ? 'main' : 'supporting'}, ${Math.round(size / 1024)} KB)`);
  }

  const list = (label, a) => console.log(`${label}: ${a.length}` + (a.length ? '\n  ' + a.join('\n  ') : ''));
  list(apply ? 'Records created' : 'Records to create', out.created);
  list(apply ? 'Existing records filled in' : 'Existing records to fill in', out.filled);
  list('Existing records unchanged', out.unchanged);
  list(apply ? 'Files attached' : 'Files to attach', out.attached);
  list('Files skipped', out.skippedFile);

  if (apply && (out.created.length || out.filled.length || out.attached.length)) {
    await db.collection('auditlogs').insertOne({
      userId: admin._id, action: 'CREATE', entityType: 'LegislativeDocument', entityId: null,
      description: `Session documents from ${path.basename(path.resolve(dir))}: ${out.created.length} record(s) created, ${out.filled.length} filled in, ${out.attached.length} file(s) attached`,
      changes: {}, createdAt: new Date(),
    });
  }
  console.log(apply ? 'Done.' : 'Dry run. Re-run with --apply to write to the database.');
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
