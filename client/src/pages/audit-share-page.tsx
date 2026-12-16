import { useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Download, FileText, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";

interface Section { key: string; title: string; headers: string[]; rows: string[][]; note?: string; source?: string }
interface SharedPack {
  farmName: string | null; farmNait: string | null; from: string; to: string; generatedAt: string; buildMs: number; preparedFor?: string;
  sharedWith: string; readOnly: true; sections: Section[];
}

const longDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-NZ", { day: "numeric", month: "long", year: "numeric" });
};

/**
 * A farm's audit pack, opened from the link the farm shared with an auditor (no sign-in).
 * Read-only: nothing here can change the farm's records. The farm can see each time it's opened.
 */
export default function AuditSharePage() {
  const { token } = useParams<{ token: string }>();
  const base = `/api/audit-share/${encodeURIComponent(token ?? "")}`;
  const { data, isLoading, error } = useQuery({
    queryKey: [base],
    queryFn: async () => {
      const res = await fetch(base, { credentials: "omit" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? "This link couldn’t be opened");
      return body as SharedPack;
    },
    retry: false,
    refetchOnWindowFocus: false,
  });

  if (isLoading) return <p className="p-6 text-sm text-muted-foreground">Opening the audit pack…</p>;
  if (error || !data) {
    return (
      <div className="max-w-xl mx-auto p-6 space-y-2">
        <h1 className="text-xl font-semibold">This audit pack can’t be opened</h1>
        <p className="text-sm text-muted-foreground">{(error as Error)?.message}. Ask the farm for a new link.</p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-6 space-y-6 bg-background min-h-screen">
      <header className="space-y-2">
        <p className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock className="h-3 w-3" />Read-only, shared with {data.sharedWith}</p>
        <h1 className="text-2xl font-bold text-pulse-forest">{data.farmName ?? "Farm"} audit pack</h1>
        <p className="text-sm text-muted-foreground">
          Records for {longDay(data.from)} to {longDay(data.to)}
          {data.preparedFor ? ` · Prepared for ${data.preparedFor}` : ""}
          {data.farmNait ? ` · NAIT number ${data.farmNait}` : ""}
          {` · Built ${new Date(data.generatedAt).toLocaleString("en-NZ")}`}
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button asChild><a href={`${base}/pdf`}><FileText className="h-4 w-4 mr-1" />Download PDF</a></Button>
          <Button asChild variant="outline"><a href={`${base}/zip`}><Download className="h-4 w-4 mr-1" />All sections as CSV (ZIP)</a></Button>
        </div>
        <p className="text-xs text-muted-foreground">
          The farm can see when this link is opened and what is downloaded. Made by Pulse from the farm’s own records; it isn’t legal advice.
        </p>
      </header>

      <nav aria-label="Sections" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {data.sections.map(s => <a key={s.key} href={`#${s.key}`} className="underline underline-offset-2">{s.title} ({s.rows.length})</a>)}
      </nav>

      {data.sections.map(s => (
        <section key={s.key} id={s.key} className="space-y-2 scroll-mt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold">{s.title}</h2>
            <a className="text-sm underline underline-offset-2" href={`${base}/csv/${s.key}`}>CSV</a>
          </div>
          {s.note && <p className="text-sm text-muted-foreground">{s.note}</p>}
          {s.source && <p className="text-xs text-muted-foreground">Source: {s.source}</p>}
          {s.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing recorded in this period.</p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/60">
                  <tr>{s.headers.map(h => <th key={h} className="px-2 py-1.5 text-left font-medium whitespace-nowrap">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {s.rows.map((r, i) => (
                    <tr key={i} className="border-t align-top">{r.map((c, j) => <td key={j} className="px-2 py-1">{c}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
