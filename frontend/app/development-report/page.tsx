"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { FileSpreadsheet, Printer } from "lucide-react";
import ProtectedShell from "../../components/layout/ProtectedShell";
import { downloadCsvRows, ReportHeader, Signatories } from "../../components/reports/ReportParts";
import { apiClient, ApiError } from "../../lib/api/client";
import { BARANGAYS, MUNICIPAL_WIDE, PDP_PILLAR_NAMES, pdpPillarOf } from "../../lib/config/sbOptions";
import { SbTerm } from "../../lib/types";

interface DevelopmentData {
  year: number | null;
  term: { id: string; label: string } | null;
  total: number;
  development: number;
  byPdpItem: { name: string; count: number }[];
  byBarangay: { barangay: string | null; total: number; development: number }[];
  generatedAt: string;
}

interface BarangayRow {
  name: string;
  total: number;
  development: number;
}

const NOT_RECORDED = "Barangay not yet recorded";
const TITLE = "Report on Ordinances for Development";

// Bars keep their colour when printed.
const PRINT_EXACT = { WebkitPrintColorAdjust: "exact", printColorAdjust: "exact" } as React.CSSProperties;

function pct(part: number, whole: number) {
  return whole > 0 ? (part / whole) * 100 : null;
}

function pctLabel(value: number | null) {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

function periodLabel(d: Pick<DevelopmentData, "year" | "term">) {
  const term = d.term ? `Sangguniang Bayan term ${d.term.label}` : "";
  if (d.year) return `Ordinances, Series of ${d.year}${term ? ` · ${term}` : ""}`;
  return term ? `Ordinances of the ${term}` : "All ordinances on record";
}

// Series years a term spans (a term's last year is shared with the next term).
function termYears(t: SbTerm, thisYear: number) {
  const from = parseInt(t.start, 10);
  const to = t.end ? parseInt(t.end, 10) : Math.max(thisYear, from);
  return Array.from({ length: to - from + 1 }, (_, i) => to - i);
}

// Pillar totals in the order of the PDP, including pillars with none; items no longer in the
// pick-list are listed after them under their own name.
function pillarRows(d: DevelopmentData) {
  const counts = new Map<string, number>(PDP_PILLAR_NAMES.map((p) => [p, 0]));
  for (const item of d.byPdpItem) {
    const pillar = pdpPillarOf(item.name);
    counts.set(pillar, (counts.get(pillar) || 0) + item.count);
  }
  return [...counts].map(([name, count]) => ({ name, count }));
}

// Every barangay, in official order, including those with no ordinances yet.
function barangayRows(d: DevelopmentData) {
  const found = new Map(d.byBarangay.map((b) => [b.barangay ?? NOT_RECORDED, b]));
  const row = (name: string): BarangayRow => ({ name, total: found.get(name)?.total ?? 0, development: found.get(name)?.development ?? 0 });
  const barangays = BARANGAYS.map(row);
  const others = d.byBarangay
    .filter((b) => b.barangay && b.barangay !== MUNICIPAL_WIDE && !BARANGAYS.includes(b.barangay))
    .map((b) => ({ name: b.barangay as string, total: b.total, development: b.development }));
  const municipalWide = row(MUNICIPAL_WIDE);
  const notRecorded = row(NOT_RECORDED);
  return { barangays: [...barangays, ...others], municipalWide, notRecorded };
}

export default function DevelopmentReportPage() {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState<number>(0);
  const [years, setYears] = useState<number[]>([thisYear]);
  const [term, setTerm] = useState<string>("");
  const [terms, setTerms] = useState<SbTerm[]>([]);
  const selectedTerm = terms.find((t) => t.id === term);
  const yearOptions = selectedTerm ? termYears(selectedTerm, thisYear) : years;
  const [data, setData] = useState<DevelopmentData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiClient
      .get<number[]>("/legislation/years")
      .then((ys) => setYears([...new Set([thisYear, ...ys])].sort((a, b) => b - a)))
      .catch(() => {});
    apiClient.get<SbTerm[]>("/legislation/terms").then(setTerms).catch(() => {});
  }, [thisYear]);

  const chooseTerm = (id: string) => {
    setTerm(id);
    const t = terms.find((x) => x.id === id);
    if (t && year && !termYears(t, thisYear).includes(year)) setYear(0);
  };

  useEffect(() => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (year) params.set("year", String(year));
    if (term) params.set("term", term);
    const qs = params.toString();
    apiClient
      .get<DevelopmentData>(`/reports/development${qs ? `?${qs}` : ""}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load report"))
      .finally(() => setLoading(false));
  }, [year, term]);

  return (
    <ProtectedShell>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <Link href="/reports" className="text-[11px] text-gray-600 hover:text-navy-900">
            ← Reports
          </Link>
          <h1 className="text-xl font-bold text-navy-900">Ordinances for development</h1>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {terms.length > 0 && (
            <label className="text-xs text-gray-600">
              SB term
              <select value={term} onChange={(e) => chooseTerm(e.target.value)} className="field-input mt-1 w-auto">
                <option value="">All terms</option>
                {terms.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                    {t.current ? " — current" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="text-xs text-gray-600">
            Series of
            <select value={year} onChange={(e) => setYear(parseInt(e.target.value, 10))} className="field-input mt-1 w-auto">
              <option value={0}>{selectedTerm ? "All years of the term" : "All years"}</option>
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <button
            onClick={() => window.print()}
            disabled={!data}
            className="flex items-center gap-1.5 rounded-md bg-navy-800 px-3 py-2 text-sm text-white hover:bg-navy-900 disabled:opacity-50"
          >
            <Printer className="h-4 w-4" /> Print / PDF
          </button>
          <button
            onClick={() => data && downloadCsv(data)}
            disabled={!data}
            className="flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-navy-900 hover:bg-gray-50 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </button>
        </div>
      </div>
      <p className="mb-4 text-xs text-gray-500 print:hidden">
        An ordinance counts as <strong>for development</strong> when it is tagged with a PDP pillar. Set the PDP pillar and the
        barangay covered on each ordinance (Edit) so it is counted in the right row. Records still waiting for admin approval
        are left out. An ordinance belongs to the SB term in which it was enacted; one with no date enacted is counted by its
        series year.
      </p>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      {loading && !data ? (
        <p className="text-sm text-gray-500">Loading...</p>
      ) : (
        data && <Report d={data} dim={loading} />
      )}
    </ProtectedShell>
  );
}

function Report({ d, dim }: { d: DevelopmentData; dim: boolean }) {
  const pillars = useMemo(() => pillarRows(d), [d]);
  const { barangays, municipalWide, notRecorded } = useMemo(() => barangayRows(d), [d]);
  const share = pct(d.development, d.total);
  const reached = barangays.filter((b) => BARANGAYS.includes(b.name) && b.development > 0).length;
  const topBarangay = [...barangays].sort((a, b) => b.development - a.development)[0];

  return (
    <article
      className={`mx-auto max-w-4xl rounded-lg border border-gray-200 bg-white p-8 text-navy-950 print:max-w-none print:border-0 print:p-0 ${dim ? "opacity-60" : ""}`}
    >
      <ReportHeader title={TITLE} period={periodLabel(d)} />

      <Section n="I" title="Municipality of Liloan">
        <div className="grid grid-cols-3 gap-3">
          <Figure label="Ordinances" value={String(d.total)} />
          <Figure label="For development" value={String(d.development)} />
          <Figure label="Share for development" value={pctLabel(share)} strong />
        </div>
        <Bar value={share} className="mt-4 h-3" />
        <p className="mt-3 text-xs text-gray-700">
          {d.total === 0
            ? "No ordinances are on record for this period."
            : `${d.development} of the ${d.total} ordinances of the Municipality of Liloan (${pctLabel(share)}) are for development. ` +
              `${reached} of the ${BARANGAYS.length} barangays have at least one ordinance for development` +
              (topBarangay && topBarangay.development > 0 ? `; ${topBarangay.name} has the most (${topBarangay.development}).` : ".")}
        </p>
      </Section>

      <Section n="II" title="Ordinances for development by PDP pillar">
        <Table
          head={["PDP pillar", "Ordinances", "% of ordinances for development", ""]}
          rows={pillars.map((p) => {
            const v = pct(p.count, d.development);
            return [p.name, p.count, pctLabel(v), <Bar key="bar" value={v} className="h-2 w-28" />];
          })}
          foot={["Total", d.development, d.development ? "100.0%" : "—", ""]}
        />
      </Section>

      <Section n="III" title="Ordinances for development per barangay">
        <p className="mb-2 text-xs text-gray-600">
          Ordinances that cover only one barangay. <em>% for development</em> is the share of that barangay&apos;s ordinances that
          are for development; <em>share of municipal total</em> is its part of all {d.development} ordinances for development.
        </p>
        <Table
          head={["#", "Barangay", "Ordinances", "For development", "% for development", "", "Share of municipal total"]}
          rows={barangays.map((b, i) => barangayCells(b, d, i + 1))}
          foot={[
            "",
            "Subtotal, barangays",
            barangays.reduce((s, b) => s + b.total, 0),
            barangays.reduce((s, b) => s + b.development, 0),
            "",
            "",
            pctLabel(pct(barangays.reduce((s, b) => s + b.development, 0), d.development)),
          ]}
        />
        <div className="mt-3">
          <Table
            head={["", "Applies to", "Ordinances", "For development", "% for development", "", "Share of municipal total"]}
            rows={[
              barangayCells({ ...municipalWide, name: "Municipal-wide (all barangays)" }, d, ""),
              ...(notRecorded.total > 0 ? [barangayCells(notRecorded, d, "")] : []),
            ]}
            foot={["", "Total, Municipality of Liloan", d.total, d.development, pctLabel(share), "", d.development ? "100.0%" : "—"]}
          />
        </div>
        {notRecorded.total > 0 && (
          <p className="mt-2 text-xs italic text-gray-600 print:hidden">
            {notRecorded.total} ordinance{notRecorded.total === 1 ? " has" : "s have"} no barangay recorded yet. Edit them to set
            the barangay covered so the per-barangay figures are complete.
          </p>
        )}
      </Section>

      <Signatories />
      <p className="mt-6 text-[10px] text-gray-400">Generated {new Date(d.generatedAt).toLocaleString("en-PH")} · Legislative Tracking System</p>
    </article>
  );
}

function barangayCells(b: BarangayRow, d: DevelopmentData, n: number | string): React.ReactNode[] {
  const v = pct(b.development, b.total);
  return [n, b.name, b.total, b.development, pctLabel(v), <Bar key="bar" value={v} className="h-2 w-20" />, pctLabel(pct(b.development, d.development))];
}

function Section({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <section className="mb-6 break-inside-avoid-page">
      <h3 className="mb-2 border-b border-gray-300 pb-1 text-sm font-bold uppercase">
        {n}. {title}
      </h3>
      {children}
    </section>
  );
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-md border px-4 py-3 ${strong ? "border-sb-700 bg-sb-50" : "border-gray-300"}`} style={PRINT_EXACT}>
      <p className="text-[11px] uppercase tracking-wide text-gray-600">{label}</p>
      <p className={`mt-1 font-serif text-3xl font-semibold tabular-nums ${strong ? "text-sb-800" : "text-navy-900"}`}>{value}</p>
    </div>
  );
}

function Bar({ value, className = "" }: { value: number | null; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-full bg-gray-200 ${className}`} style={PRINT_EXACT}>
      <div className="h-full rounded-full bg-sb-700" style={{ ...PRINT_EXACT, width: `${Math.min(100, value ?? 0)}%` }} />
    </div>
  );
}

function Table({ head, rows, foot }: { head: string[]; rows: React.ReactNode[][]; foot?: React.ReactNode[] }) {
  const numeric = (j: number) => head[j] !== "" && j > 1;
  return (
    <table className="w-full border-collapse text-xs">
      <thead>
        <tr>
          {head.map((h, j) => (
            <th key={j} className={`border border-gray-300 bg-gray-50 px-2 py-1 font-semibold ${numeric(j) ? "text-right" : "text-left"}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i} className="break-inside-avoid">
            {row.map((cell, j) => (
              <td key={j} className={`border border-gray-300 px-2 py-1 align-middle ${numeric(j) ? "text-right tabular-nums" : ""}`}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      {foot && (
        <tfoot>
          <tr className="font-semibold">
            {foot.map((cell, j) => (
              <td key={j} className={`border border-gray-300 bg-gray-50 px-2 py-1 ${numeric(j) ? "text-right tabular-nums" : ""}`}>
                {cell}
              </td>
            ))}
          </tr>
        </tfoot>
      )}
    </table>
  );
}

function downloadCsv(d: DevelopmentData) {
  const pillars = pillarRows(d);
  const { barangays, municipalWide, notRecorded } = barangayRows(d);
  const brgy = (b: BarangayRow) => [b.name, b.total, b.development, pctLabel(pct(b.development, b.total)), pctLabel(pct(b.development, d.development))];
  const lines: (string | number)[][] = [
    ["Sangguniang Bayan ng Liloan, Southern Leyte"],
    [TITLE],
    [periodLabel(d)],
    [],
    ["Municipality of Liloan"],
    ["Ordinances", "For development", "% for development"],
    [d.total, d.development, pctLabel(pct(d.development, d.total))],
    [],
    ["By PDP pillar"],
    ["PDP pillar", "Ordinances", "% of ordinances for development"],
    ...pillars.map((p) => [p.name, p.count, pctLabel(pct(p.count, d.development))]),
    [],
    ["Per barangay"],
    ["Barangay", "Ordinances", "For development", "% for development", "Share of municipal total"],
    ...barangays.map(brgy),
    brgy({ ...municipalWide, name: "Municipal-wide (all barangays)" }),
    ...(notRecorded.total > 0 ? [brgy(notRecorded)] : []),
    ["Total, Municipality of Liloan", d.total, d.development, pctLabel(pct(d.development, d.total)), d.development ? "100.0%" : "—"],
  ];
  const period = [d.term ? `term-${d.term.id}` : "", d.year ? `CY${d.year}` : ""].filter(Boolean).join("-") || "all-years";
  downloadCsvRows(lines, `SB-Liloan-development-report-${period}.csv`);
}
