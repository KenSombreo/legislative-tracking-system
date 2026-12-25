// Set Status to "Approved" on records that have none. Only empty statuses are filled; a status someone set
// is never changed. By default only records with a date enacted or adopted are filled (they were passed);
// add --include-undated to fill the ones without a date too.
// Plain JS, so it runs inside the backend container (mongoose is there).
//
//   node fill-status.js                     dry run: counts, and the undated records left out
//   node fill-status.js --apply             writes
//   node fill-status.js --include-undated [--apply]
//
// Database: DATABASE_URL, else mongodb://localhost:27017/legislative_tracking.

const mongoose = require('mongoose');

const DB = process.env.DATABASE_URL || 'mongodb://localhost:27017/legislative_tracking';
const STATUS = 'Approved';
const TYPES = ['ORDINANCE', 'APPROPRIATION_ORDINANCE', 'RESOLUTION'];

(async () => {
  const apply = process.argv.includes('--apply');
  const includeUndated = process.argv.includes('--include-undated');
  await mongoose.connect(DB);
  const db = mongoose.connection.db;
  const L = db.collection('legislativedocuments');

  const empty = { status: { $in: [null, ''] } };
  const dated = { $or: [{ dateEnacted: { $ne: null } }, { dateAdopted: { $ne: null } }] };
  const undated = { dateEnacted: null, dateAdopted: null };
  const target = includeUndated ? empty : { ...empty, ...dated };

  let total = 0;
  for (const t of TYPES) {
    const n = await L.countDocuments({ ...target, documentType: t });
    const left = includeUndated ? 0 : await L.countDocuments({ ...empty, ...undated, documentType: t });
    total += n;
    console.log(`${t.padEnd(24)} ${apply ? 'set' : 'to set'}: ${String(n).padStart(5)}` + (left ? `   left empty (no date): ${left}` : ''));
  }

  if (!includeUndated) {
    const rest = await L.find({ ...empty, ...undated }).project({ documentType: 1, documentNumber: 1, year: 1, title: 1 }).sort({ year: 1 }).toArray();
    if (rest.length) {
      console.log(`\nNo date, so left empty (${rest.length}); add --include-undated to set these too:`);
      for (const r of rest) console.log(`  ${r.documentType.padEnd(24)} ${String(r.documentNumber).padEnd(10)} ${String(r.title || '').slice(0, 80)}`);
    }
  }

  if (apply && total) {
    const res = await L.updateMany(target, { $set: { status: STATUS, updatedAt: new Date() } });
    const admin = await db.collection('users').findOne({ role: 'ADMIN' });
    await db.collection('auditlogs').insertOne({
      userId: admin ? admin._id : null, action: 'UPDATE', entityType: 'LegislativeDocument', entityId: null,
      description: `Bulk status: set "${STATUS}" on ${res.modifiedCount} record(s) that had no status` + (includeUndated ? ' (including undated)' : ''),
      changes: {}, createdAt: new Date(),
    });
    console.log(`\nDone: ${res.modifiedCount} record(s) set to "${STATUS}".`);
  } else console.log(`\n${total} record(s) would be set to "${STATUS}". Dry run; re-run with --apply to write.`);
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
