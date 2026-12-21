// An outside person's own page (build guide P2): what they can see on this farm, until when, and
// that every view is recorded. An auditor opens the audit packs here; a vet authorises treatment plans.
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useGuestAccess } from "@/lib/guest-access";
import { safetyApi as api } from "@/lib/safety-people";
import { GUEST_KIND_INFO, GUEST_PAGES } from "@shared/guest-access";
import { AuthoriseForm, AuthorisationsList } from "@/components/guest/VetAuthorisations";

const PAGE_NAMES: Record<string, string> = {
  "/app/animals": "Animals", "/app/treatments": "Treatments", "/app/medicines": "Medicines", "/app/veterinary": "Veterinary",
  "/app/vaccination": "Vaccination", "/app/health-monitoring": "Health monitoring", "/app/lab-results": "Lab results",
  "/app/health-analytics": "Health analytics", "/app/health": "Health reports", "/app/alerts": "Withholding and reminders",
  "/app/stock-reconciliation": "Stock report", "/app/financial": "Financials",
  "/app/pastures": "Pastures", "/app/pasture-walk": "Pasture walk", "/app/pasture-rotation": "Rotation", "/app/land": "Growth, crops and feed budget",
  "/app/farm-map": "Farm map",
};

export default function MyAccessPage() {
  const access = useGuestAccess();
  if (!access) return <div className="p-6 text-muted-foreground">Loading…</div>;
  if (!access.guest || !access.kind) {
    return <div className="p-6"><p>You're a member of this farm. <Link href="/app" className="underline">Go to the overview</Link>.</p></div>;
  }
  const info = GUEST_KIND_INFO[access.kind];
  const pages = GUEST_PAGES[access.kind];

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-bold">{access.farmName}</h1>
        <p className="text-muted-foreground">You have access as the farm's {info.label.toLowerCase()}.</p>
      </div>
      <Card>
        <CardContent className="space-y-2 pt-6">
          {access.active ? (
            <>
              <p><span className="font-medium">You can see:</span> {info.area}</p>
              <p><span className="font-medium">Until:</span> {access.endsOn} (it stops working at the start of that day)</p>
            </>
          ) : (
            <p role="alert">Your access to this farm has ended. Ask the farm if you need it again.</p>
          )}
          <p className="text-sm text-muted-foreground">The farm can see everything you open here in its activity log, and can end your access at any time.</p>
        </CardContent>
      </Card>

      {access.active && pages && pages.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Open</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {pages.filter(p => PAGE_NAMES[p]).map(p => (
              <Button key={p} variant="outline" asChild><Link href={p}>{PAGE_NAMES[p]}</Link></Button>
            ))}
          </CardContent>
        </Card>
      )}

      {access.active && (access.kind === "auditor" || access.kind === "family") && <Packs />}

      {access.active && access.kind === "vet" && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Authorise a treatment plan</CardTitle>
              <CardDescription>Recorded with your name and the date, and shown to the farm.</CardDescription>
            </CardHeader>
            <CardContent><AuthoriseForm /></CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Treatment plans authorised for this farm</CardTitle></CardHeader>
            <CardContent><AuthorisationsList canRevoke /></CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

interface Pack { id: string; from: string; to: string; builtAt: string; preparedFor: string | null }

function Packs() {
  const { data, isLoading } = useQuery<{ packs: Pack[] }>({ queryKey: ["/api/audit-packs"], queryFn: () => api("/api/audit-packs") });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Audit packs</CardTitle>
        <CardDescription>The farm's records for a period, as the farm built them.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {isLoading && <p className="text-muted-foreground">Loading…</p>}
        {data && data.packs.length === 0 && <p className="text-muted-foreground">The farm hasn't built an audit pack yet.</p>}
        {data?.packs.map(p => (
          <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
            <div>
              <span className="font-medium">{p.from} to {p.to}</span>
              {p.preparedFor && <span className="text-muted-foreground"> · for {p.preparedFor}</span>}
              <div className="text-muted-foreground">Built {new Date(p.builtAt).toLocaleDateString("en-NZ")}</div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" asChild><a href={`/api/audit-packs/${p.id}/pdf`}>PDF</a></Button>
              <Button size="sm" variant="outline" asChild><a href={`/api/audit-packs/${p.id}/zip`}>CSV files</a></Button>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

