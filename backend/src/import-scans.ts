// Attaches scanned PDFs to their records. Each PDF's number is read from its filename. The file is
// COPIED into FILE_STORAGE_PATH; the source folder is left untouched. A record with no matching
// entry is created, with its title taken from the filename. Files already attached (same original
// file name on the same record) are skipped, so it is safe to re-run.
// Text extraction / OCR runs on the copied files the next time the backend starts.
//
//   npx ts-node src/import-scans.ts "D:\2026 reso & ord"            (dry run: shows the plan)
//   npx ts-node src/import-scans.ts "D:\2026 reso & ord" --apply
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';

dotenv.config();
import { LegislativeDocumentSchema } from './legislation/schemas/legislative-document.schema';
import { DocumentFileSchema } from './documents/schemas/document-file.schema';
import { UserSchema } from './users/schemas/user.schema';

const YEAR = 2026;

type DocType = 'RESOLUTION' | 'ORDINANCE' | 'APPROPRIATION_ORDINANCE';
interface Parsed {
  file: string;
  type: DocType;
  number: string;
  titleFromName: string | null;
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : e.name.toLowerCase().endsWith('.pdf') ? [p] : [];
  });
}

function titleAfterDash(rest: string): string | null {
  const t = rest.replace(/^[\s\-–]+/, '').trim();
  return t || null;
}

function parse(file: string): Parsed | null {
  const name = path.basename(file).replace(/\.pdf$/i, '');
  let m: RegExpMatchArray | null;

  // "Appro Ord No. 2026- 01 - Reversion MAGSO", "Appro Ord No. 2026-26 Reversion ..."
  if ((m = name.match(/^Appro\.?\s*Ord\.?\s*No\.?\s*(\d{4})\s*-\s*(\d+)(.*)$/i))) {
    return { file, type: 'APPROPRIATION_ORDINANCE', number: `${m[1]}-${m[2].padStart(2, '0')}`, titleFromName: titleAfterDash(m[3]) };
  }
  // "Ord No. 2026-396 - Live hog & meat price regulation"
  if ((m = name.match(/^Ord\.?\s*No\.?\s*(\d{4})\s*-\s*(\d+)(.*)$/i))) {
    return { file, type: 'ORDINANCE', number: `${m[1]}-${m[2]}`, titleFromName: titleAfterDash(m[3]) };
  }
  // "Res. No. 01s2026", "Res. No. 12s 2026"
  if ((m = name.match(/^Res\.?\s*No\.?\s*(\d+)\s*s\s*\d{4}\s*$/i))) {
    return { file, type: 'RESOLUTION', number: String(parseInt(m[1], 10)), titleFromName: null };
  }
  // "Res No. 153-2026 - ...", "Res No. 120-20260-Budget referral", "Res No. 328-2028 - ..." (year typos)
  if ((m = name.match(/^Res\.?\s*No\.?\s*(\d+)\s*-\s*\d{4,5}(.*)$/i))) {
    return { file, type: 'RESOLUTION', number: String(parseInt(m[1], 10)), titleFromName: titleAfterDash(m[2]) };
  }
  return null;
}

async function main() {
  const root = process.argv[2];
  const apply = process.argv.includes('--apply');
  if (!root || !fs.existsSync(root)) throw new Error('Pass the folder of scanned PDFs as the first argument');
  const storageDir = path.resolve(process.env.FILE_STORAGE_PATH || './storage');

  await mongoose.connect(process.env.DATABASE_URL || 'mongodb://localhost:27017/legislative_tracking');
  const User = mongoose.model('User', UserSchema);
  const Legislation = mongoose.model('LegislativeDocument', LegislativeDocumentSchema);
  const DocumentFile = mongoose.model('DocumentFile', DocumentFileSchema);

  try {
    const admin = await User.findOne({ username: 'admin' });
    if (!admin) throw new Error('Admin user not found — run the seed script first');

    const files = walk(root);
    const unparsed: string[] = [];
    const parsed: Parsed[] = [];
    for (const f of files) {
      const p = parse(f);
      if (p) parsed.push(p);
      else unparsed.push(f);
    }

    // Two files claiming the same number: attach both, but flag them.
    const seen = new Map<string, string[]>();
    for (const p of parsed) {
      const k = `${p.type} ${p.number}`;
      seen.set(k, [...(seen.get(k) || []), path.basename(p.file)]);
    }

    let attached = 0;
    let created = 0;
    let skipped = 0;
    const createdList: string[] = [];

    for (const p of parsed) {
      const fileName = path.basename(p.file);
      let record = await Legislation.findOne({ documentType: p.type, documentNumber: p.number, year: YEAR });

      if (record) {
        const already = await DocumentFile.exists({ legislativeDocumentId: record._id, originalFileName: fileName });
        if (already) {
          skipped++;
          continue;
        }
      } else {
        createdList.push(`${p.type} ${p.number}  —  ${p.titleFromName ?? '(no title in filename)'}`);
        created++;
        if (apply) {
          record = await Legislation.create({
            documentType: p.type,
            documentNumber: p.number,
            year: YEAR,
            title: p.titleFromName,
            createdBy: admin._id,
          });
        }
      }

      attached++;
      if (!apply) continue;

      const storagePath = `${uuidv4()}-${fileName}`;
      await fs.promises.copyFile(p.file, path.join(storageDir, storagePath), fs.constants.COPYFILE_EXCL);
      const size = (await fs.promises.stat(p.file)).size;
      const doc = await DocumentFile.create({
        legislativeDocumentId: record!._id,
        fileName: storagePath,
        originalFileName: fileName,
        mimeType: 'application/pdf',
        fileSize: size,
        storagePath,
        fileUrl: `/api/documents/file/${storagePath}`,
        documentCategory: 'MAIN_DOCUMENT',
        isPublic: true,
        textStatus: 'PENDING',
        uploadedBy: admin._id,
      });
      await Legislation.updateOne({ _id: record!._id }, { $addToSet: { documents: doc._id } });
    }

    if (apply && attached) {
      await mongoose.connection.db!.collection('auditlogs').insertOne({
        userId: admin._id,
        action: 'CREATE',
        entityType: 'DocumentFile',
        entityId: null,
        description: `Imported ${attached} scanned PDF(s) from "${root}" (${created} new record(s))`,
        changes: {},
        createdAt: new Date(),
      });
    }

    console.log(`${files.length} PDF(s) found, ${parsed.length} recognised.`);
    console.log(`${apply ? 'Attached' : 'Would attach'} ${attached} file(s); ${skipped} already attached.`);
    console.log(`${apply ? 'Created' : 'Would create'} ${created} new record(s):`);
    createdList.forEach((l) => console.log('  + ' + l));
    const dups = [...seen].filter(([, v]) => v.length > 1);
    if (dups.length) {
      console.log('Same number on more than one file (all attached to one record):');
      dups.forEach(([k, v]) => console.log(`  ! ${k}: ${v.join('  |  ')}`));
    }
    if (unparsed.length) {
      console.log('Filenames not recognised (not imported):');
      unparsed.forEach((f) => console.log('  ? ' + f));
    }
    if (!apply) console.log('Dry run. Re-run with --apply to copy the files and write to the database.');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('Failed:', err?.message || err);
  process.exit(1);
});
