import Image from "next/image";

// Letterhead and signature block shared by the printed reports.

export function ReportHeader({ title, period }: { title: string; period: string }) {
  return (
    <header className="mb-6 text-center">
      <div className="flex items-center justify-center gap-4 sm:gap-8">
        <Image src="/logo.png" alt="Seal of the Sangguniang Bayan, Liloan, Southern Leyte" width={88} height={88} className="h-20 w-20 shrink-0" priority />
        <div className="min-w-0">
          <p className="text-xs">Republic of the Philippines</p>
          <p className="text-xs">Province of Southern Leyte</p>
          <p className="text-xs">Municipality of Liloan</p>
          <p className="mt-1 font-serif text-base font-semibold">OFFICE OF THE SANGGUNIANG BAYAN</p>
        </div>
        <Image src="/bagong-pilipinas.png" alt="Bagong Pilipinas" width={86} height={80} className="h-20 w-auto shrink-0" priority />
      </div>
      <div className="mt-3 border-b-2 border-emerald-800" />
      <h2 className="mt-4 font-serif text-xl font-bold uppercase">{title}</h2>
      <p className="text-sm">{period}</p>
    </header>
  );
}

export function Signatories() {
  return (
    <div className="mt-12 grid grid-cols-2 gap-12 break-inside-avoid text-sm">
      {[
        ["Prepared by:", "Secretary to the Sangguniang Bayan"],
        ["Noted by:", "Municipal Vice Mayor / Presiding Officer"],
      ].map(([label, role]) => (
        <div key={label}>
          <p>{label}</p>
          <div className="mt-10 border-b border-gray-800" />
          <p className="mt-1 text-xs">{role}</p>
        </div>
      ))}
    </div>
  );
}

// Writes rows as a CSV with a UTF-8 BOM, which Excel opens directly (keeps ñ and dashes intact).
export function downloadCsvRows(lines: (string | number)[][], fileName: string) {
  const csv = lines.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
