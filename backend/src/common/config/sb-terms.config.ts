import { BadRequestException } from '@nestjs/common';

// Terms of office of the Sangguniang Bayan, newest first. A measure belongs to the term in which it was
// adopted (resolutions) or enacted (ordinances); one with neither date falls back to its series year and
// is counted in the term in office on July 1 of that year.
//
// Dates are Philippine dates; each term runs until the next one starts. Since 1992 terms start on June 30
// every three years. Only the current SB's number is confirmed (its Order of Business is headed
// "11th Sangguniang Bayan"); add the others' numbers to `name` once the office confirms them.
// Older boundaries follow the national local elections; correct them here if the office's records differ.
export interface SbTerm {
  id: string;
  name?: string;
  start: string; // YYYY-MM-DD, first day of the term
}

export const SB_TERMS: SbTerm[] = [
  { id: '2025', name: '11th Sangguniang Bayan', start: '2025-06-30' },
  { id: '2022', start: '2022-06-30' },
  { id: '2019', start: '2019-06-30' },
  { id: '2016', start: '2016-06-30' },
  { id: '2013', start: '2013-06-30' },
  { id: '2010', start: '2010-06-30' },
  { id: '2007', start: '2007-06-30' },
  { id: '2004', start: '2004-06-30' },
  { id: '2001', start: '2001-06-30' },
  { id: '1998', start: '1998-06-30' },
  { id: '1995', start: '1995-06-30' },
  { id: '1992', start: '1992-06-30' },
  { id: '1988', start: '1988-02-02' }, // first officials elected under the 1987 Constitution
  { id: '1986', name: 'Officers-in-charge', start: '1986-03-01' },
  { id: '1980', start: '1980-03-03' },
  { id: '1972', start: '1972-01-01' }, // extended under martial law until the 1980 elections
  { id: '1968', start: '1968-01-01' },
  { id: '1964', start: '1964-01-01' },
  { id: '1960', start: '1960-01-01' },
  { id: '1956', start: '1956-01-01' },
  { id: '1952', start: '1952-01-01' },
  { id: '1948', start: '1948-01-01' },
  { id: '1946', name: 'Post-war', start: '1946-01-01' },
];

const at = (ymd: string) => new Date(`${ymd}T00:00:00+08:00`);
const yearOf = (ymd: string) => Number(ymd.slice(0, 4));

function bounds(index: number) {
  const term = SB_TERMS[index];
  const next = SB_TERMS[index - 1];
  return { start: at(term.start), end: next ? at(next.start) : null };
}

// The term in office on a given date.
function termIndexAt(date: Date) {
  return SB_TERMS.findIndex((_, i) => {
    const { start, end } = bounds(i);
    return date >= start && (!end || date < end);
  });
}

export function listTerms(now = new Date()) {
  const current = termIndexAt(now);
  return SB_TERMS.map((t, i) => {
    const { start, end } = bounds(i);
    const startYear = yearOf(t.start);
    const endYear = end ? yearOf(SB_TERMS[i - 1].start) : startYear + 3;
    const years = `${startYear}–${endYear}`;
    return {
      id: t.id,
      label: t.name ? `${years} (${t.name})` : years,
      start: t.start,
      end: end ? SB_TERMS[i - 1].start : null,
      current: i === current,
    };
  });
}

export function termLabel(id: string) {
  return listTerms().find((t) => t.id === id)?.label ?? id;
}

// Mongo filter for the measures of a term.
export function termFilter(id: string) {
  const index = SB_TERMS.findIndex((t) => t.id === id);
  if (index < 0) throw new BadRequestException(`Unknown term "${id}"`);
  const { start, end } = bounds(index);
  const range: any = { $gte: start };
  if (end) range.$lt = end;
  // Undated measures: series years whose July 1 falls in this term.
  const firstYear = yearOf(SB_TERMS[index].start) - 1;
  const lastYear = (index > 0 ? yearOf(SB_TERMS[index - 1].start) : new Date().getFullYear()) + 1;
  const years: number[] = [];
  for (let y = firstYear; y <= lastYear; y++) if (termIndexAt(at(`${y}-07-01`)) === index) years.push(y);
  return {
    $or: [
      { dateAdopted: range },
      { dateAdopted: null, dateEnacted: range },
      { dateAdopted: null, dateEnacted: null, year: { $in: years } },
    ],
  };
}
