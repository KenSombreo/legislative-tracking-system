// Merges the records and document files of a db-transfer export into a live database WITHOUT
// deleting anything: users, SB members, minutes, calendar, requests etc. are not touched.
//
// - A record that already exists (same type, number and year) keeps its values; only its empty
//   fields are filled in from the export, and the export's files are attached to it.
// - A record that does not exist is added.
// - Files are attached only if their stored copy is already in the storage folder (unpack the
//   storage tar first). Files already attached are skipped, so it is safe to run twice.
//
// Run inside the backend container (it uses the container's mongoose and DATABASE_URL):
//   docker cp merge-records.js legislative-tracking-backend:/app/merge-records.js
//   docker exec legislative-tracking-backend node merge-records.js /tmp/legislative_tracking.json           (dry run)
//   docker exec legislative-tracking-backend node merge-records.js /tmp/legislative_tracking.json --apply
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const { EJSON } = mongoose.mongo.BSON;

// Fields the export may fill in when the live record has none.
const FILLABLE = [
  'title', 'classification', 'status', 'remarks', 'dateEnacted', 'dateAdopted', 'dateApprovedByLCE',
  'dateEnactedApprovedBySP', 'author', 'sponsor', 'proponent', 'committee', 'pdpPillar', 'barangay',
  'spResolutionNumber', 'sector', 'onlineLink',
];

// Numbers in one form: "2020 -253" -> "2020-253", "2926-410" -> "2026-410", appropriations "2026-01".
function normalize(type, number, year) {
  const s = String(number).trim();
  if (type === 'RESOLUTION') return { number: s.replace(/\s+/g, ''), year };
  const m = s.match(/^(\d{4})\s*-\s*(\d+)\s*-?\s*([A-Za-z])?$/);
  if (!m) return { number: s, year };
  let y = +m[1];
  if (y >= 2900 && y < 3000) y -= 900; // 2926 -> 2026
  const n = type === 'APPROPRIATION_ORDINANCE' ? m[2].replace(/^0+(?=\d)/, '').padStart(2, '0') : String(+m[2]);
  return { number: `${y}-${n}${m[3] ? '-' + m[3].toUpperCase() : ''}`, year: y };
}
const keyOf = (t, y, n) => `${t}|${y}|${n}`;
const empty = (v) => v === null || v === undefined || v === '';

async function main() {
  const file = process.argv[2];
  const apply = process.argv.includes('--apply');
  if (!file || !fs.existsSync(file)) throw new Error('Usage: node merge-records.js <export.json> [--apply]');
  const storageDir = path.resolve(process.env.FILE_STORAGE_PATH || 'storage');

  const dump = EJSON.parse(fs.readFileSync(file, 'utf8'), { relaxed: false });
  const srcRecords = dump.collections.legislativedocuments || [];
  const srcFiles = dump.collections.documentfiles || [];
  console.log(`Export of "${dump.database}" taken ${dump.exportedAt}: ${srcRecords.length} records, ${srcFiles.length} files`);

  await mongoose.connect(process.env.DATABASE_URL);
  const db = mongoose.connection.db;
  const Records = db.collection('legislativedocuments');
  const Files = db.collection('documentfiles');

  try {
    const admin = await db.collection('users').findOne({ username: 'admin' });
    if (!admin) throw new Error('No "admin" user in this database');

    // Live records by normalized key; fix the odd numbers on the way.
    const live = new Map();
    const renumbered = [];
    for (const d of await Records.find({}, { projection: { documentType: 1, documentNumber: 1, year: 1 } }).toArray()) {
      const n = normalize(d.documentType, d.documentNumber, d.year);
      if (n.number !== d.documentNumber || n.year !== d.year) {
        renumbered.push(`${d.documentNumber} (${d.year}) -> ${n.number} (${n.year})`);
        if (apply) await Records.updateOne({ _id: d._id }, { $set: { documentNumber: n.number, year: n.year } });
      }
      live.set(keyOf(d.documentType, n.year, n.number), d._id);
    }

    const idMap = new Map(); // export record id -> live record id
    let added = 0, filled = 0, unchanged = 0;
    for (const r of srcRecords) {
      const n = normalize(r.documentType, r.documentNumber, r.year);
      const k = keyOf(r.documentType, n.year, n.number);
      const liveId = live.get(k);
      if (liveId) {
        idMap.set(String(r._id), liveId);
        const cur = await Records.findOne({ _id: liveId });
        const set = {};
        for (const f of FILLABLE) if (empty(cur[f]) && !empty(r[f])) set[f] = r[f];
        if (Object.keys(set).length) {
          filled++;
          if (apply) await Records.updateOne({ _id: liveId }, { $set: { ...set, updatedAt: new Date() } });
        } else unchanged++;
        continue;
      }
      // New record. Keep its id unless the live database already uses it.
      const id = (await Records.findOne({ _id: r._id }, { projection: { _id: 1 } })) ? new mongoose.Types.ObjectId() : r._id;
      idMap.set(String(r._id), id);
      live.set(k, id);
      added++;
      if (apply) {
        await Records.insertOne({
          ...r,
          _id: id,
          documentNumber: n.number,
          year: n.year,
          documents: [],
          createdBy: admin._id,
          updatedBy: null,
          reviewedBy: null,
        });
      }
    }

    let attached = 0, already = 0, missing = 0;
    const missingList = [];
    for (const f of srcFiles) {
      const recordId = idMap.get(String(f.legislativeDocumentId));
      if (!recordId) continue;
      if (await Files.findOne({ storagePath: f.storagePath }, { projection: { _id: 1 } })) {
        already++;
        continue;
      }
      if (!fs.existsSync(path.join(storageDir, f.storagePath))) {
        missing++;
        if (missingList.length < 20) missingList.push(f.originalFileName);
        continue;
      }
      attached++;
      if (!apply) continue;
      const doc = { ...f, legislativeDocumentId: recordId, uploadedBy: admin._id, textStatus: 'PENDING', extractedText: '' };
      if (await Files.findOne({ _id: f._id }, { projection: { _id: 1 } })) doc._id = new mongoose.Types.ObjectId();
      await Files.insertOne(doc);
      await Records.updateOne({ _id: recordId }, { $addToSet: { documents: doc._id } });
    }

    if (apply) {
      await db.collection('auditlogs').insertOne({
        userId: admin._id,
        action: 'CREATE',
        entityType: 'LegislativeDocument',
        entityId: null,
        description: `Merged archive import: ${added} record(s) added, ${filled} filled in, ${attached} file(s) attached`,
        changes: {},
        createdAt: new Date(),
      });
    }

    const v = apply ? '' : 'would be ';
    console.log(`Records: ${added} ${v}added, ${filled} existing ${v}filled in, ${unchanged} existing unchanged`);
    console.log(`Existing records ${v}renumbered: ${renumbered.length}`);
    renumbered.forEach((r) => console.log('  ' + r));
    console.log(`Files: ${attached} ${v}attached, ${already} already attached, ${missing} missing from ${storageDir}`);
    if (missing) {
      console.log('  Missing (first 20) — was the storage tar unpacked into the mounted storage folder?');
      missingList.forEach((m) => console.log('   ' + m));
    }
    if (!apply) console.log('Dry run. Re-run with --apply to write to the database.');
    else console.log('Done. Restart the backend so it indexes / OCRs the new files.');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('Failed:', err && err.message ? err.message : err);
  process.exit(1);
});
