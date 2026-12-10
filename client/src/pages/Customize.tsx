import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Database, FileUp, GitMerge, Sigma, BarChart3 } from "lucide-react";
import { PageHeader } from "@/components/Shell";
import { useWs, wk } from "@/lib/api";

export default function Customize() {
  const { wsId } = useWs();
  const { data: b } = useQuery<any>({ queryKey: wk(wsId, "project") });
  const n = (k: string) => (b ? (b as any)[k]?.length ?? 0 : "…");
  const items = [
    { href: "/sources", icon: FileUp, t: "Documents", d: "Each file, how it was read and recognised, and its extracted text or fields. Correct a document type here.", c: `${n("documents")} documents` },
    { href: "/pipelines", icon: GitMerge, t: "Cleaning rules", d: "Which column became which field, date and number formats, currencies, filters and rejected rows.", c: "One pipeline per table" },
    { href: "/models", icon: Database, t: "Combined data", d: "The reconciled tables: merged spelling variants, removed duplicates, joins between documents.", c: `${n("models")} data models` },
    { href: "/metrics", icon: Sigma, t: "Metrics & KPIs", d: "The definition behind every number. Edit a formula once and every dashboard updates.", c: "Governed definitions" },
    { href: "/dashboards", icon: BarChart3, t: "Dashboards", d: "Rename, add or remove charts, change filters, or create your own dashboard.", c: `${n("dashboards")} dashboards` },
  ];
  return (
    <div>
      <PageHeader title="Customize" desc="Atlas made every choice below automatically. You never need to touch them, but each one can be reviewed and changed. Re-analyzing keeps your changes." />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {items.map((x) => (
          <Link key={x.href} href={x.href} className="surface group flex flex-col p-5 transition-shadow hover:shadow-lg" data-testid={`link-customize-${x.href.slice(1)}`}>
            <x.icon className="h-5 w-5 text-muted-foreground" />
            <div className="mt-3 font-medium">{x.t}</div>
            <div className="mt-1 text-sm text-muted-foreground">{x.d}</div>
            <div className="mt-auto flex items-center justify-between pt-4 text-xs text-muted-foreground"><span>{x.c}</span><ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" /></div>
          </Link>
        ))}
      </div>
    </div>
  );
}
