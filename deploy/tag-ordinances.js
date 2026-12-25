// Suggest, then apply, the barangay and PDP pillar of ordinances, which the Development Report counts.
// Plain JS, so it runs inside the backend container (mongoose is there), or locally with NODE_PATH.
//
//   node tag-ordinances.js suggest <out.csv>            write a suggestion per ordinance, from its title
//   node tag-ordinances.js apply <reviewed.csv> [--apply] set the "Barangay" / "PDP item" columns;
//                                                         dry run unless --apply
//
// Apply matches ordinances by year + number and fills only fields that are still empty, so a value
// someone already set in the system is never overwritten. An empty cell leaves the field alone.
// Database: DATABASE_URL, else mongodb://localhost:27017/legislative_tracking.

const fs = require('fs');
const mongoose = require('mongoose');

const DB = process.env.DATABASE_URL || 'mongodb://localhost:27017/legislative_tracking';

// Must match frontend/lib/config/sbOptions.ts.
const MUNICIPAL_WIDE = 'Municipal-wide';
const BARANGAYS = [
  ['Amaga', /amaga/],
  ['Anilao', /anilao/],
  ['Bahay', /(brgy\.?|barangay|barrio)\s+bahay/],
  ['Cagbungalon', /cagbungalon/],
  ['Cali-an', /cali-?an\b/],
  ['Caligangan', /caligangan/],
  ['Candayuman', /candayuman/],
  ['Catig/Caritas Village', /catig|caritas/],
  ['Estela', /(brgy\.?|barangay|barrio)\s+estela/],
  ['Fatima', /(brgy\.?|barangay|barrio)\s+fatima/],
  ['Gud-an', /gud-?an\b/],
  ['Guintoylan', /guintoylan/],
  ['Himay-angan', /himay-?angan/],
  ['Ilag', /(brgy\.?|barangay|barrio)\s+ilag/],
  ['Magaupas', /magaupas/],
  ['Malangsa', /malangsa/],
  ['Molopolo', /molopolo/],
  ['Pandan', /(brgy\.?|barangay|barrio)\s+pandan/],
  ['Poblacion', /poblacion|\btown proper\b/],
  // "Quezon St." / "Roxas St." are streets, not the barangays.
  ['Pres. Quezon (Maugoc)', /pres(ident|\.)?\s*quezon|maugoc/],
  ['President Roxas (Nailong)', /pres(ident|\.)?\s*roxas|nailong/],
  ['San Isidro', /san isidro/],
  ['San Roque', /san roque/],
  ['Tabugon', /tabugon/],
];
const ALL_AREAS = /\b(all|every|each|neighbou?ring)\s+(the\s+)?(barangays|barrios)\b|\band (the )?(barrios|barangays)\b/;

const PDP_PILLARS = {
  'I. Human Capital Development': [
    'Local Scholarship', 'Alternative Learning System (ALS) Support', 'Early Childhood Care and Development (ECCD)',
    'Skills Development and Livelihood Training Center', 'Youth Employability', 'Local Internship Program',
    'Healthcare (UHC-Local Implementation)', 'Nutrition Improvement', 'Mental Health and Wellness',
  ],
  'II. Economic': ['II. Economic'],
  'IV. Climate & Disaster Resilience': [
    'Local Climate Change Action Plan (LCCAP) Adoption', 'Green Building and Climate-Smart Infrastructure',
    'Urban Greening and Tree-Planting',
    'Local Disaster Risk Reduction and Management (LDRRM) Institutionalization',
    'Community-Based Early Warning System', 'Evacuation Center and Safe Shelter Standards',
    'Solid Waste Management and Plastic Regulation', 'Watershed and Coastal Management', 'Climate Resilient Agriculture',
  ],
  'V. Good Governance & Social Protection': [
    'Full Disclosure and Transparency', "Citizens' Charter and Anti-Red Tape",
    'Participatory Governance and Local Special Bodies (LSB) Strengthening',
    'Socialized Housing and Informal Settler Support',
    'Local Sectoral Support: Persons with Disability (PWDs)', 'Local Sectoral Support: Senior Citizens',
    'Local Sectoral Support: Solo Parents and Women', 'Local Sectoral Support: Children',
    'Local Social Protection Program', 'Local Performance and Accountability Review',
    'Integrity and Ethics in Public Service', 'Barangay Good Governance Incentives',
  ],
};
const PILLAR_OF = {};
for (const [p, items] of Object.entries(PDP_PILLARS)) for (const i of items) PILLAR_OF[i] = p;

// First match wins. "medium": the title names the topic; "low": a looser link, check it.
const PDP_RULES = [
  [/nutrition|breast ?feed|feeding program|iodiz|malnutri/, 'Nutrition Improvement', 'medium'],
  [/scholar/, 'Local Scholarship', 'medium'],
  [/alternative learning|\bals\b/, 'Alternative Learning System (ALS) Support', 'medium'],
  [/day ?care|eccd|early childhood|child development/, 'Early Childhood Care and Development (ECCD)', 'medium'],
  [/\bintern(s|ship)?\b/, 'Local Internship Program', 'medium'],
  [/youth employ|\bspes\b|employment of (the )?youth/, 'Youth Employability', 'medium'],
  [/skills?|livelihood|vocational|training cent/, 'Skills Development and Livelihood Training Center', 'medium'],
  [/mental health|drug (rehab|dependen)|wellness/, 'Mental Health and Wellness', 'medium'],
  [/fire code|fire (prevention|safety)/, 'Local Disaster Risk Reduction and Management (LDRRM) Institutionalization', 'medium'],
  [/health|hospital|medical|philhealth|universal health|sanitat|immuniz|dengue|covid|vaccin|rural health|birthing|maternal/, 'Healthcare (UHC-Local Implementation)', 'medium'],
  [/climate change|lccap/, 'Local Climate Change Action Plan (LCCAP) Adoption', 'medium'],
  [/green building|climate.smart/, 'Green Building and Climate-Smart Infrastructure', 'medium'],
  [/tree.planting|greening|reforest|plant(ing)? (of )?trees|cutting of trees/, 'Urban Greening and Tree-Planting', 'medium'],
  [/early warning/, 'Community-Based Early Warning System', 'medium'],
  [/evacuation/, 'Evacuation Center and Safe Shelter Standards', 'medium'],
  [/disaster|drrm|calamit|rescue|fire (prevention|safety)/, 'Local Disaster Risk Reduction and Management (LDRRM) Institutionalization', 'medium'],
  [/solid waste|garbage|plastic|styro|litter|waste materials|wrappers|refuse|dumping|ecological waste/, 'Solid Waste Management and Plastic Regulation', 'medium'],
  [/watershed|coastal|marine|sanctuary|no.take|mangrove|coral reef|fishery reserve|mariculture|foreshore|seashore|shoreline|sand and gravel|quarry|dynamite|illegal fishing/, 'Watershed and Coastal Management', 'medium'],
  [/organic (agri|farm)|climate.resilient agri/, 'Climate Resilient Agriculture', 'medium'],
  [/full disclosure|transparen|freedom of information|\bfoi\b/, 'Full Disclosure and Transparency', 'medium'],
  [/citizen'?s'? charter|red tape|ease of doing business|business one.stop|streamlin/, "Citizens' Charter and Anti-Red Tape", 'medium'],
  [/local special bod|people'?s council|civil society|\bcsos?\b|accreditation of (ngo|po)/, 'Participatory Governance and Local Special Bodies (LSB) Strengthening', 'medium'],
  [/housing|informal settler|relocation|squatt/, 'Socialized Housing and Informal Settler Support', 'medium'],
  [/disabilit|\bpwds?\b|handicap/, 'Local Sectoral Support: Persons with Disability (PWDs)', 'medium'],
  [/senior citizen|elderly|older person/, 'Local Sectoral Support: Senior Citizens', 'medium'],
  [/solo parent|women|gender|\bgad\b|vawc|violence against|kasambahay|household helper/, 'Local Sectoral Support: Solo Parents and Women', 'medium'],
  [/child|minors?\b|juvenile|curfew|youth|kabataan|students?\b/, 'Local Sectoral Support: Children', 'low'],
  [/social (protection|welfare|services)|indigent|poverty|\b4ps\b|cash assistance|burial assistance/, 'Local Social Protection Program', 'medium'],
  [/performance|accountability review|incentive.*employee|productivity/, 'Local Performance and Accountability Review', 'low'],
  [/ethic|integrity|code of conduct|anti.corruption/, 'Integrity and Ethics in Public Service', 'medium'],
  [/barangay.*(incentive|award)|seal of good/, 'Barangay Good Governance Incentives', 'medium'],
  [/tourism|tourist|eco.?tour|investment|investor|cooperative|entrepreneur|agricultur|farmer|fisherfolk|livestock|market|trade fair|commerce|economic/, 'II. Economic', 'medium'],
  [/revenue code|\btax(es)?\b|\bfees?\b|rent(al)?s?\b|levy|charges|franchise|business permit|license/, 'II. Economic', 'low'],
];

function suggestBarangay(title) {
  const t = title.toLowerCase();
  const found = BARANGAYS.filter(([, re]) => re.test(t)).map(([n]) => n);
  if (found.length === 1 && ALL_AREAS.test(t))
    return [MUNICIPAL_WIDE, 'low', `names ${found[0]} and also other barangays/barrios`];
  if (found.length === 1) return [found[0], 'high', `title names ${found[0]}`];
  if (found.length > 1) return ['', 'check', `title names several barangays: ${found.join(', ')}`];
  return [MUNICIPAL_WIDE, 'low', 'no barangay named in the title'];
}

function suggestPdp(title) {
  const t = title.toLowerCase();
  const hits = PDP_RULES.filter(([re]) => re.test(t));
  if (!hits.length) return ['', '', 'no development keyword in the title'];
  let [, item, conf] = hits[0];
  // Creating, abolishing or re-grading a staff position touches the topic only indirectly.
  if (/plantilla|\bposition\b|salary grade/.test(t)) conf = 'low';
  const also = [...new Set(hits.slice(1).map((h) => h[1]))].filter((i) => i !== item);
  const m = t.match(hits[0][0]);
  return [item, conf, `"${m[0]}"` + (also.length ? `; also matches: ${also.join(' | ')}` : '')];
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const HEADER = ['Year', 'Number', 'Title', 'Barangay', 'Barangay confidence', 'Barangay reason',
  'PDP item', 'PDP pillar', 'PDP confidence', 'PDP reason', 'Current barangay', 'Current PDP item'];

async function suggest(out) {
  const L = mongoose.connection.db.collection('legislativedocuments');
  const docs = await L.find({ documentType: 'ORDINANCE' }, { projection: { year: 1, documentNumber: 1, title: 1, barangay: 1, pdpPillar: 1 } }).toArray();
  docs.sort((a, b) => (a.year - b.year) || String(a.documentNumber).localeCompare(String(b.documentNumber), undefined, { numeric: true }));
  const lines = [HEADER];
  const tally = { bgy: {}, pdp: {} };
  for (const d of docs) {
    const title = (d.title || '').replace(/\s+/g, ' ').trim();
    let [bgy, bConf, bWhy] = suggestBarangay(title);
    let [pdp, pConf, pWhy] = suggestPdp(title);
    if (d.barangay) [bgy, bConf, bWhy] = ['', 'set', 'already set in the system; left as is'];
    if (d.pdpPillar) [pdp, pConf, pWhy] = ['', 'set', 'already set in the system; left as is'];
    tally.bgy[bgy || '(blank)'] = (tally.bgy[bgy || '(blank)'] || 0) + 1;
    const pk = pdp ? `${PILLAR_OF[pdp]} (${pConf})` : '(none)';
    tally.pdp[pk] = (tally.pdp[pk] || 0) + 1;
    lines.push([d.year, d.documentNumber, title, bgy, bConf, bWhy, pdp, pdp ? PILLAR_OF[pdp] : '', pConf, pWhy, d.barangay || '', d.pdpPillar || '']);
  }
  fs.writeFileSync(out, '\uFEFF' + lines.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n');
  console.log(`Wrote ${docs.length} ordinances to ${out}`);
  console.log('Barangay:', tally.bgy);
  console.log('PDP:', tally.pdp);
}

async function apply(file, write) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  const head = rows.shift().map((h) => h.trim());
  const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error(`Column "${n}" not found`); return i; };
  const [cY, cN, cB, cP] = [col('Year'), col('Number'), col('Barangay'), col('PDP item')];
  const validB = new Set([MUNICIPAL_WIDE, ...BARANGAYS.map((b) => b[0])]);
  const L = mongoose.connection.db.collection('legislativedocuments');
  const s = { barangay: 0, pdp: 0, keptB: 0, keptP: 0, notFound: [], invalid: [] };
  for (const r of rows) {
    const year = Number(r[cY]), number = (r[cN] || '').trim();
    const bgy = (r[cB] || '').trim(), pdp = (r[cP] || '').trim();
    if (!bgy && !pdp) continue;
    if (bgy && !validB.has(bgy)) { s.invalid.push(`${number}: barangay "${bgy}"`); continue; }
    if (pdp && !PILLAR_OF[pdp]) { s.invalid.push(`${number}: PDP item "${pdp}"`); continue; }
    const doc = await L.findOne({ documentType: 'ORDINANCE', year, documentNumber: number });
    if (!doc) { s.notFound.push(`${year} ${number}`); continue; }
    const set = {};
    if (bgy) { if (doc.barangay) s.keptB++; else { set.barangay = bgy; s.barangay++; } }
    if (pdp) { if (doc.pdpPillar) s.keptP++; else { set.pdpPillar = pdp; s.pdp++; } }
    if (write && Object.keys(set).length) await L.updateOne({ _id: doc._id }, { $set: { ...set, updatedAt: new Date() } });
  }
  console.log(`Barangay set on ${s.barangay}, PDP item set on ${s.pdp} ordinances`);
  console.log(`Left as is (already set in the system): barangay ${s.keptB}, PDP ${s.keptP}`);
  if (s.invalid.length) console.log(`Skipped, value not in the system's pick-list (${s.invalid.length}):\n  ` + s.invalid.join('\n  '));
  if (s.notFound.length) console.log(`Not found (${s.notFound.length}): ${s.notFound.join(', ')}`);
  if (write && (s.barangay || s.pdp)) {
    const admin = await mongoose.connection.db.collection('users').findOne({ role: 'ADMIN' });
    await mongoose.connection.db.collection('auditlogs').insertOne({
      userId: admin ? admin._id : null, action: 'UPDATE', entityType: 'LegislativeDocument', entityId: null,
      description: `Tagged ordinances from ${require('path').basename(file)}: barangay set on ${s.barangay}, PDP item on ${s.pdp}`,
      changes: {}, createdAt: new Date(),
    });
  }
  console.log(write ? 'Done.' : 'Dry run. Re-run with --apply to write to the database.');
}

(async () => {
  const [cmd, file, flag] = process.argv.slice(2);
  if (!['suggest', 'apply'].includes(cmd) || !file) {
    console.log('Usage: node tag-ordinances.js suggest <out.csv> | apply <reviewed.csv> [--apply]');
    process.exit(1);
  }
  await mongoose.connect(DB);
  try {
    if (cmd === 'suggest') await suggest(file);
    else await apply(file, flag === '--apply');
  } finally {
    await mongoose.disconnect();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
