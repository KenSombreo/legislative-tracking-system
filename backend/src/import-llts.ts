// Imports the LLTS archive folder: records from its Excel lists, files from its document folders.
//
//   npx ts-node src/import-llts.ts "D:\LILOAN LEGISLATIVE TRACKING SYSTEM (LLTS) DECEMBER 22, 2026"           (dry run)
//   npx ts-node src/import-llts.ts "D:\LILOAN LEGISLATIVE TRACKING SYSTEM (LLTS) DECEMBER 22, 2026" --apply
//
// Records: every row of the Excel lists in "LEGISLATIVE TRACKING SYSTEM (Resolution & Ordinances)"
// becomes a record, unless one with the same type/number/year exists; then only its empty fields
// are filled in. Documents with a file but no row get a record titled from the filename.
// Files: per record, one scanned PDF is attached as the main document; the Word draft is used
// only when there is no scan. Extra files in a per-document folder (e.g. a code's table of
// contents) are attached as supporting documents. Files are COPIED; the source is left untouched.
// Safe to re-run: files already attached to a record (same original name) are skipped.
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import mongoose from 'mongoose';
import * as XLSX from 'xlsx';
import { v4 as uuidv4 } from 'uuid';

dotenv.config();
import { LegislativeDocumentSchema } from './legislation/schemas/legislative-document.schema';
import { DocumentFileSchema } from './documents/schemas/document-file.schema';
import { UserSchema } from './users/schemas/user.schema';

type DocType = 'RESOLUTION' | 'ORDINANCE' | 'APPROPRIATION_ORDINANCE';
const TYPE_LABEL: Record<DocType, string> = { RESOLUTION: 'Res', ORDINANCE: 'Ord', APPROPRIATION_ORDINANCE: 'Appro' };
const MIN_YEAR = 1940;
const MAX_YEAR = new Date().getFullYear() + 1;

// ---------- numbers ----------

function fullYear(y: string | number): number {
  const n = typeof y === 'number' ? y : parseInt(y, 10);
  if (n >= 100) return n;
  return n >= 40 ? 1900 + n : 2000 + n;
}
function validYear(y: number) {
  return y >= MIN_YEAR && y <= MAX_YEAR;
}

// Canonical number as stored in documentNumber.
function canonical(type: DocType, year: number, num: number, suffix = ''): string {
  const s = suffix ? `-${suffix.toUpperCase()}` : '';
  if (type === 'RESOLUTION') return `${num}${s}`;
  if (type === 'APPROPRIATION_ORDINANCE') return `${year}-${String(num).padStart(2, '0')}${s}`;
  return `${year}-${num}${s}`;
}
const keyOf = (type: DocType, year: number, number: string) => `${type}|${year}|${number}`;

// Reads a number cell from a list: "2020 -253", "87-4", "95-048", 6, "67-A", "2026-01", "01".
function parseListNumber(type: DocType, raw: any, fallbackYear: number | null): { year: number; number: string } | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().replace(/\s+/g, ' ');
  if (!s) return null;
  let m = s.match(/^(\d{2,4})\s*-\s*(\d+)\s*-?\s*([A-Za-z])?$/);
  if (m && type !== 'RESOLUTION') {
    const year = fullYear(m[1]);
    if (validYear(year)) return { year, number: canonical(type, year, parseInt(m[2], 10), m[3]) };
  }
  m = s.match(/^(\d+)\s*-?\s*([A-Za-z])?$/);
  if (m && fallbackYear) return { year: fallbackYear, number: canonical(type, fallbackYear, parseInt(m[1], 10), m[2]) };
  return null;
}

// ---------- cells ----------

function str(v: any): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s && s !== '-' ? s : null;
}

function parseDate(v: any): Date | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    return d && validYear(d.y) ? new Date(d.y, d.m - 1, d.d) : null;
  }
  const s = String(v)
    .trim()
    .replace(/\./g, ' ')
    .replace(/\bSept\b/i, 'Sep')
    .replace(/\s+/g, ' ');
  if (!/\d{4}/.test(s)) return null;
  const d = new Date(s);
  if (isNaN(d.getTime()) || !validYear(d.getFullYear())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// ---------- Excel lists ----------

interface Row {
  type: DocType;
  year: number;
  number: string;
  fields: Record<string, any>;
  source: string;
}

const H = (h: any) => String(h ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

function columnMap(header: any[], type: DocType) {
  const idx = (test: (h: string) => boolean) => header.findIndex((h) => test(H(h)));
  const number =
    type === 'RESOLUTION'
      ? idx((h) => h === 'res. no.')
      : type === 'ORDINANCE'
        ? idx((h) => h.startsWith('mun. ord. no'))
        : idx((h) => /^(appro\. ord\. no|appropriation ord\. no)/.test(h));
  return {
    number,
    sbRes: type === 'APPROPRIATION_ORDINANCE' ? idx((h) => h === 'res. no.') : -1,
    date: idx((h) => /^date (adopted|enacted)\s*(\/ approved)?$/.test(h) || h === 'date adopted / approved' || h === 'date adopted/ approved'),
    lce: idx((h) => /^date approved by (the )?(lce|mayor)/.test(h)),
    sp: idx((h) => /^date (enacted\/ ?approved|approved) by sp/.test(h)),
    spRes: idx((h) => h === 'sp res. no.'),
    classification: idx((h) => /^(classifi-?cation|subject)$/.test(h)),
    title: idx((h) => h === 'title'),
    person: idx((h) => h === 'sponsor' || h === 'author'),
    status: idx((h) => h === 'status'),
    remarks: idx((h) => h === 'remarks'),
    pdp: idx((h) => h === 'pdp' || h === 'pillars'),
    link: idx((h) => h === 'online link'),
  };
}

function readList(file: string, type: DocType, sheetFilter: (name: string) => boolean, listYear: number | null): Row[] {
  const wb = XLSX.readFile(file);
  const out: Row[] = [];
  for (const sheetName of wb.SheetNames.filter(sheetFilter)) {
    const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
    const hi = rows.findIndex((r) => r.some((c) => H(c) === 'title'));
    if (hi < 0) continue;
    const col = columnMap(rows[hi], type);
    if (col.number < 0 || col.title < 0) continue;
    // A resolution list whose numbering starts over mid-year (1992, new council): the second
    // series is numbered "92-03" etc., as the office wrote them.
    let prev = 0;
    let secondSeries = false;
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i];
      const get = (c: number) => (c >= 0 ? r[c] : '');
      const date = parseDate(get(col.date));
      const title = str(get(col.title));
      let n = parseListNumber(type, get(col.number), listYear ?? (date ? date.getFullYear() : null));
      if (!n || !title) continue;
      if (type === 'RESOLUTION' && listYear) {
        const v = parseInt(n.number, 10);
        if (prev && v < prev - 5) secondSeries = true;
        prev = v;
        if (secondSeries) n = { year: n.year, number: `${String(listYear).slice(2)}-${String(v).padStart(2, '0')}` };
      }
      const isRes = type === 'RESOLUTION';
      const sbRes = str(get(col.sbRes));
      const remarks = [str(get(col.remarks)), sbRes ? `SB Res. No. ${sbRes}` : null].filter(Boolean).join('; ') || null;
      out.push({
        type,
        year: n.year,
        number: n.number,
        source: `${path.basename(file)}#${i + 1}`,
        fields: {
          title,
          classification: str(get(col.classification)),
          status: str(get(col.status)),
          remarks,
          dateAdopted: isRes ? date : null,
          dateEnacted: isRes ? null : date,
          dateApprovedByLCE: parseDate(get(col.lce)),
          dateEnactedApprovedBySP: parseDate(get(col.sp)),
          sponsor: isRes ? str(get(col.person)) : null,
          author: isRes ? null : str(get(col.person)),
          spResolutionNumber: str(get(col.spRes)),
          pdpPillar: str(get(col.pdp)),
          onlineLink: str(get(col.link))?.startsWith('http') ? str(get(col.link)) : null,
        },
      });
    }
  }
  return out;
}

// Lists in priority order: a field is taken from the first list that has it.
function loadLists(listDir: string): Row[] {
  const resDir = path.join(listDir, 'RESOLUTIONS');
  const ordDir = path.join(listDir, 'ORDINANCES');
  const xl = (d: string) => fs.readdirSync(d).filter((f) => /\.xlsx?$/i.test(f) && !f.startsWith('~$'));
  const rows: Row[] = [];

  const resFiles = xl(resDir);
  const yearOf = (f: string) => parseInt(f.match(/(\d{4})/)![1], 10);
  // Plain "YYYY.xls" first, then "Scanned YYYY.xls" (mostly adds online links).
  for (const f of [...resFiles.filter((f) => !/scanned/i.test(f)), ...resFiles.filter((f) => /scanned/i.test(f))]) {
    rows.push(...readList(path.join(resDir, f), 'RESOLUTION', (s) => !/^ord/i.test(s), yearOf(f)));
  }

  const ordFiles = xl(ordDir);
  const approFiles = ordFiles.filter((f) => /appropriation/i.test(f));
  // Half-year lists are the most complete, then the yearly and the "Scanned" ones.
  const approRank = (f: string) => (/scanned/i.test(f) ? 2 : /(jan|july)/i.test(f) ? 0 : 1);
  for (const f of approFiles.sort((a, b) => approRank(a) - approRank(b) || b.localeCompare(a))) {
    rows.push(...readList(path.join(ordDir, f), 'APPROPRIATION_ORDINANCE', () => true, yearOf(f)));
  }
  const ordRank = (f: string) => (/consolidated/i.test(f) ? (/scanned/i.test(f) ? 1 : 2) : 0);
  for (const f of ordFiles.filter((f) => !/appropriation/i.test(f)).sort((a, b) => ordRank(a) - ordRank(b) || b.localeCompare(a))) {
    rows.push(...readList(path.join(ordDir, f), 'ORDINANCE', () => true, null));
  }
  // Ordinance sheets kept inside some yearly resolution lists.
  for (const f of resFiles.filter((f) => !/scanned/i.test(f))) {
    rows.push(...readList(path.join(resDir, f), 'ORDINANCE', (s) => /^ord/i.test(s), null));
  }
  return rows;
}

// ---------- document files ----------

interface FileRef {
  path: string;
  type: DocType;
  year: number;
  number: string;
  titleFromName: string | null;
  isPdf: boolean;
  size: number;
  mtime: number;
  // Supporting file of a per-document folder (table of contents, adopting resolution...).
  supporting: boolean;
}

function titleFrom(rest: string): string | null {
  const t = rest
    .replace(/\.(pdf|docx?)$/i, '')
    .replace(/^[\s\-–,.]+/, '')
    .replace(/\s*\((\d+|a|autosaved)\)\s*$/i, '')
    .trim();
  return t && /[a-z]{3}/i.test(t) ? t : null;
}

// Parses a file or folder name. folderYear is the year folder it sits in, when there is one.
function parseName(name: string, area: 'RES' | 'ORD', folderYear: number | null): Omit<FileRef, 'path' | 'isPdf' | 'size' | 'mtime' | 'supporting'> | null {
  const n = name.replace(/\.(pdf|docx?)$/i, '').replace(/\s+/g, ' ').trim();
  let m: RegExpMatchArray | null;

  if (area === 'ORD' || /^res\.? no\.? ?\d+ s\. ?\d{4}/i.test(n)) {
    // Appropriation ordinances: "AO No. 01 2023", "AO NO. 2025-01", "Appropriation Ord. No. 2023-20", "Appro Ord No. 2026-01 - x"
    if ((m = n.match(/^(?:ao|appro(?:pr\w*)?\.? ?ord\.?) ?no\.? ?(\d{4}) ?- ?(\d+)(.*)$/i))) {
      const year = +m[1];
      return { type: 'APPROPRIATION_ORDINANCE', year, number: canonical('APPROPRIATION_ORDINANCE', year, +m[2]), titleFromName: titleFrom(m[3]) };
    }
    if ((m = n.match(/^(?:ao|appro(?:priation)?\.? ?ord\.?) ?no\.? ?(\d+) (\d{4})(.*)$/i))) {
      const year = +m[2];
      return { type: 'APPROPRIATION_ORDINANCE', year, number: canonical('APPROPRIATION_ORDINANCE', year, +m[1]), titleFromName: titleFrom(m[3]) };
    }
    // "Res. No. 92 s. 1970- ..." filed among the ordinances.
    if ((m = n.match(/^res\.? no\.? ?(\d+) s\. ?(\d{4})(.*)$/i))) {
      const year = +m[2];
      return { type: 'RESOLUTION', year, number: canonical('RESOLUTION', year, +m[1]), titleFromName: titleFrom(m[3]) };
    }
    // "MO No. 11 s. 1970", "Ord. No. 6-A s. 1972", "MO 1 S. 1970"
    if ((m = n.match(/^(?:mo|ord(?:inance)?)\.? ?(?:no\.?)? ?(\d+)(?:-?([a-z]))? s\. ?(\d{4})(.*)$/i))) {
      const year = +m[3];
      return { type: 'ORDINANCE', year, number: canonical('ORDINANCE', year, +m[1], m[2]), titleFromName: titleFrom(m[4]) };
    }
    // "MO 2001-121", "MOs99-096", "ORD# 1954-1-TAX", "Ordinance No. 2013 - 190", "MO 1 - 1972"
    if ((m = n.match(/^(?:mun\.? )?(?:mo|ord(?:inance)?)\.?#? ?(?:no\.?)? ?s? ?(\d{1,4}) ?- ?(\d{1,4})(.*)$/i))) {
      let [a, b] = [m[1], m[2]];
      if (b.length === 4 && a.length < 4) [a, b] = [b, a];
      const year = fullYear(a);
      if (!validYear(year)) return null;
      return { type: 'ORDINANCE', year, number: canonical('ORDINANCE', year, +b), titleFromName: titleFrom(m[3]) };
    }
    return null;
  }

  // Resolutions. The year folder decides the year; the filename's number is the resolution number.
  // "res01s89", "100s2016", "Res. No. 164s2022", "Res134 s23", "Res67As1990", "res08s92 (a)",
  // "res58 (A)s94", "res01s7", "Res139s20a"
  if ((m = n.match(/^(?:res\.? ?(?:no\.?)? ?)?(\d+) ?\(?([a-rt-z])?\)? ?s ?(\d{1,4})(?:[a-z]\b)?\b(.*)$/i))) {
    const year = folderYear ?? fullYear(m[3]);
    return { type: 'RESOLUTION', year, number: canonical('RESOLUTION', year, +m[1], m[2]), titleFromName: titleFrom(m[4]) };
  }
  // "Res No. 01-2025 - x", "Res 57-2025 - x"; "res92-03" is the year first (1992's second series).
  if ((m = n.match(/^res\.? ?(?:no\.?)? ?(\d{1,4}) ?- ?(\d{1,5})(.*)$/i))) {
    const [a, b] = [m[1], m[2]];
    const fy = folderYear ? String(folderYear) : null;
    if (fy && a === fy.slice(2) && b.length <= 3) {
      return { type: 'RESOLUTION', year: folderYear!, number: `${a}-${b.padStart(2, '0')}`, titleFromName: titleFrom(m[3]) };
    }
    const year = folderYear ?? fullYear(b.slice(0, 4));
    return { type: 'RESOLUTION', year, number: canonical('RESOLUTION', year, +a), titleFromName: titleFrom(m[3]) };
  }
  return null;
}

function walkFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walkFiles(p) : [p];
  });
}

function collectFiles(root: string, listDirName: string) {
  const refs: FileRef[] = [];
  const ignored: string[] = [];
  const unparsed: string[] = [];
  for (const file of walkFiles(root)) {
    const rel = path.relative(root, file);
    const base = path.basename(file);
    if (!/\.(pdf|docx?)$/i.test(base) || base.startsWith('~$')) {
      if (!/\.xlsx?$/i.test(base)) ignored.push(rel);
      continue;
    }
    if (/^cover\b/i.test(base)) {
      ignored.push(rel);
      continue;
    }
    const parts = rel.split(path.sep);
    const area: 'RES' | 'ORD' = parts[0] === 'MUN. RESOLUTIONS' ? 'RES' : 'ORD';
    const yearPart = parts.find((p) => /^\d{4}$/.test(p));
    const folderYear = yearPart ? +yearPart : null;
    const stat = fs.statSync(file);
    const common = { path: file, isPdf: /\.pdf$/i.test(base), size: stat.size, mtime: stat.mtimeMs };

    // Inside a per-document folder ("MO 2021-275", "MO No. 2022-291 - The Code of ..."): the
    // folder's number comes from the main file in it when there is one (folder names have typos).
    const parentName = parts[parts.length - 2];
    const parentParsed = parts.length > 2 ? parseName(parentName, area, folderYear) : null;
    const own = parseName(base, area, folderYear);
    if (parentParsed) {
      const siblings = fs.readdirSync(path.dirname(file)).map((f) => parseName(f, area, folderYear)).filter(Boolean);
      const anchor = siblings[0] ?? parentParsed;
      if (own) refs.push({ ...own, ...common, supporting: false });
      else refs.push({ ...anchor!, titleFromName: anchor!.titleFromName, ...common, supporting: true });
      continue;
    }
    if (own) refs.push({ ...own, ...common, supporting: false });
    else unparsed.push(rel);
  }
  return { refs, ignored, unparsed };
}

// One main file per record: a scan if there is one (prefer one in a "scanned" folder, then the
// largest), else the most recently saved Word file.
function pickMain(files: FileRef[]): FileRef | null {
  const mains = files.filter((f) => !f.supporting);
  const pdfs = mains.filter((f) => f.isPdf);
  if (pdfs.length) {
    return pdfs.sort((a, b) => Number(/scanned/i.test(b.path)) - Number(/scanned/i.test(a.path)) || b.size - a.size)[0];
  }
  return mains.sort((a, b) => Number(/\.docx$/i.test(b.path)) - Number(/\.docx$/i.test(a.path)) || b.mtime - a.mtime)[0] ?? null;
}

function pickSupporting(files: FileRef[]): FileRef[] {
  const sup = files.filter((f) => f.supporting);
  // Same document as PDF and Word: keep the PDF.
  const byStem = new Map<string, FileRef>();
  for (const f of sup) {
    const stem = path.basename(f.path).replace(/\.(pdf|docx?)$/i, '').toLowerCase();
    const cur = byStem.get(stem);
    if (!cur || (f.isPdf && !cur.isPdf)) byStem.set(stem, f);
  }
  return [...byStem.values()];
}

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

// ---------- main ----------

async function main() {
  const root = process.argv[2];
  const apply = process.argv.includes('--apply');
  if (!root || !fs.existsSync(root)) throw new Error('Pass the LLTS folder as the first argument');
  const listDirName = 'LEGISLATIVE TRACKING SYSTEM (Resolution & Ordinances)';
  const storageDir = path.resolve(process.env.FILE_STORAGE_PATH || './storage');
  const report: string[] = [];
  const log = (s: string) => report.push(s);

  // Records from the lists, merged per key (first list with a value wins).
  const rows = loadLists(path.join(root, listDirName));
  const listed = new Map<string, Row>();
  for (const r of rows) {
    const k = keyOf(r.type, r.year, r.number);
    const cur = listed.get(k);
    if (!cur) {
      listed.set(k, { ...r, fields: { ...r.fields } });
      continue;
    }
    for (const [f, v] of Object.entries(r.fields)) if (cur.fields[f] == null && v != null) cur.fields[f] = v;
  }

  const { refs, ignored, unparsed } = collectFiles(root, listDirName);
  const filesByKey = new Map<string, FileRef[]>();
  for (const f of refs) {
    const k = keyOf(f.type, f.year, f.number);
    filesByKey.set(k, [...(filesByKey.get(k) || []), f]);
  }

  await mongoose.connect(process.env.DATABASE_URL || 'mongodb://localhost:27017/legislative_tracking');
  const User = mongoose.model('User', UserSchema);
  const Legislation = mongoose.model('LegislativeDocument', LegislativeDocumentSchema);
  const DocumentFile = mongoose.model('DocumentFile', DocumentFileSchema);

  try {
    const admin = await User.findOne({ username: 'admin' });
    if (!admin) throw new Error('Admin user not found — run the seed script first');

    // Existing records, keyed by their number in canonical form.
    const existing = new Map<string, any>();
    const renumber: { id: any; from: string; to: string; year: number }[] = [];
    for (const d of await Legislation.find({}, { documentType: 1, documentNumber: 1, year: 1 }).lean()) {
      const type = d.documentType as DocType;
      let year = d.year;
      let parsed = parseListNumber(type, d.documentNumber, year);
      // "2926-410": 2026 mistyped.
      const typo = type !== 'RESOLUTION' && String(d.documentNumber).match(/^29(\d{2})\s*-\s*(\d+)$/);
      if (!parsed && typo) parsed = { year: 2000 + +typo[1], number: canonical(type, 2000 + +typo[1], +typo[2]) };
      if (!parsed) continue;
      if (type !== 'RESOLUTION' && parsed.year !== year) year = parsed.year;
      const number = parsed.number;
      if (number !== d.documentNumber || year !== d.year) renumber.push({ id: d._id, from: `${d.documentNumber} (${d.year})`, to: `${number} (${year})`, year });
      existing.set(keyOf(type, year, number), { ...d, _canon: number, _year: year });
    }

    const allKeys = new Set([...listed.keys(), ...filesByKey.keys()]);
    const stats = { created: 0, filled: 0, unchanged: 0, mainPdf: 0, mainWord: 0, supporting: 0, alreadyAttached: 0, bytes: 0 };
    const perYear = new Map<string, { records: number; withFile: number; created: number }>();
    const noFile: string[] = [];
    const notListed: string[] = [];

    if (apply) {
      for (const r of renumber) await Legislation.updateOne({ _id: r.id }, { $set: { documentNumber: r.to.split(' (')[0], year: r.year } });
    }

    const sorted = [...allKeys].sort();
    for (const k of sorted) {
      const [type, yearStr, number] = k.split('|') as [DocType, string, string];
      const year = +yearStr;
      const row = listed.get(k);
      const files = filesByKey.get(k) || [];
      const main = pickMain(files);
      const supporting = pickSupporting(files);
      const titleFromFile = files.find((f) => f.titleFromName)?.titleFromName ?? null;

      const py = `${TYPE_LABEL[type]} ${year}`;
      const yr = perYear.get(py) || { records: 0, withFile: 0, created: 0 };
      yr.records++;
      if (main) yr.withFile++;
      perYear.set(py, yr);
      if (!main) noFile.push(`${TYPE_LABEL[type]} ${number} (${year})`);
      if (!row) notListed.push(`${TYPE_LABEL[type]} ${number} (${year})  ←  ${path.basename((main ?? files[0]).path)}`);

      // Find or create the record; fill empty fields from the list.
      let ex = existing.get(k);
      const fields = row ? { ...row.fields } : { title: titleFromFile };
      let recordId: any = ex?._id;
      if (!ex) {
        stats.created++;
        yr.created++;
        if (apply) {
          const doc = await Legislation.create({ documentType: type, documentNumber: number, year, ...fields, createdBy: admin._id });
          recordId = doc._id;
        }
      } else {
        const full: any = await Legislation.findById(ex._id).lean();
        const set: Record<string, any> = {};
        for (const [f, v] of Object.entries(fields)) if (v != null && (full[f] == null || full[f] === '')) set[f] = v;
        if (Object.keys(set).length) {
          stats.filled++;
          if (apply) await Legislation.updateOne({ _id: ex._id }, { $set: set });
        } else stats.unchanged++;
      }

      // Attach files.
      const toAttach: { f: FileRef; category: string }[] = [];
      if (main) toAttach.push({ f: main, category: 'MAIN_DOCUMENT' });
      for (const s of supporting) toAttach.push({ f: s, category: 'SUPPORTING_DOCUMENT' });
      for (const { f, category } of toAttach) {
        const originalFileName = path.basename(f.path);
        if (recordId && (await DocumentFile.exists({ legislativeDocumentId: recordId, originalFileName }))) {
          stats.alreadyAttached++;
          continue;
        }
        if (category === 'MAIN_DOCUMENT') f.isPdf ? stats.mainPdf++ : stats.mainWord++;
        else stats.supporting++;
        stats.bytes += f.size;
        if (!apply) continue;
        const storagePath = `${uuidv4()}-${originalFileName}`;
        await fs.promises.copyFile(f.path, path.join(storageDir, storagePath), fs.constants.COPYFILE_EXCL);
        const doc = await DocumentFile.create({
          legislativeDocumentId: recordId,
          fileName: storagePath,
          originalFileName,
          mimeType: MIME[path.extname(originalFileName).toLowerCase()],
          fileSize: f.size,
          storagePath,
          fileUrl: `/api/documents/file/${storagePath}`,
          documentCategory: category,
          isPublic: category === 'MAIN_DOCUMENT',
          textStatus: 'PENDING',
          uploadedBy: admin._id,
        });
        await Legislation.updateOne({ _id: recordId }, { $addToSet: { documents: doc._id } });
      }
    }

    if (apply) {
      await mongoose.connection.db!.collection('auditlogs').insertOne({
        userId: admin._id,
        action: 'CREATE',
        entityType: 'LegislativeDocument',
        entityId: null,
        description: `Imported LLTS archive "${root}": ${stats.created} new record(s), ${stats.filled} filled in, ${stats.mainPdf + stats.mainWord + stats.supporting} file(s) attached`,
        changes: {},
        createdAt: new Date(),
      });
    }

    const verb = apply ? '' : 'would be ';
    console.log(`List rows read: ${rows.length} (${listed.size} distinct records)`);
    console.log(`Files: ${refs.length} recognised, ${unparsed.length} not recognised, ${ignored.length} ignored (covers / non-documents)`);
    console.log(`Records: ${stats.created} ${verb}created, ${stats.filled} existing ${verb}filled in, ${stats.unchanged} existing unchanged`);
    console.log(`Existing records ${verb}renumbered to the standard form: ${renumber.length}`);
    console.log(
      `Files ${verb}attached: ${stats.mainPdf} scanned PDF + ${stats.mainWord} Word (no scan) as main, ${stats.supporting} supporting; ${stats.alreadyAttached} already attached. ${(stats.bytes / 1048576).toFixed(0)} MB`,
    );
    console.log(`Records with no file: ${noFile.length}; files with no list row: ${notListed.length}`);

    log('== Per type/year: records | with a file | new');
    for (const [k, v] of [...perYear].sort()) log(`${k.padEnd(12)} ${String(v.records).padStart(4)} ${String(v.withFile).padStart(5)} ${String(v.created).padStart(5)}`);
    log('\n== Existing records renumbered');
    renumber.forEach((r) => log(`  ${r.from}  →  ${r.to}`));
    log('\n== Files not recognised (not imported)');
    unparsed.forEach((f) => log('  ' + f));
    log('\n== Ignored');
    ignored.forEach((f) => log('  ' + f));
    log('\n== Documents with a file but no row in the lists (titled from filename)');
    notListed.forEach((f) => log('  ' + f));
    log('\n== Records in the lists with no file');
    noFile.forEach((f) => log('  ' + f));
    const reportPath = path.resolve(process.argv.find((a) => a.startsWith('--report='))?.slice(9) || 'import-llts-report.txt');
    fs.writeFileSync(reportPath, report.join('\n'));
    console.log(`Details: ${reportPath}`);
    if (!apply) console.log('Dry run. Re-run with --apply to copy the files and write to the database.');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('Failed:', err?.stack || err);
  process.exit(1);
});
