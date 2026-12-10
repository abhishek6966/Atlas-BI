import { ReactNode, useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { LayoutGrid, BarChart3, MessageSquareText, KeyRound, Settings, Moon, Sun, Menu, X, ArrowLeft, FolderTree, SlidersHorizontal, ListChecks, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWs, wk } from "@/lib/api";
import { BackButton } from "@/components/BackButton";
import { cn } from "@/lib/utils";
import type { Dashboard } from "@shared/schema";
import logoUrl from "@/assets/logo.png";

export function Logo({ className = "h-6 w-6" }: { className?: string }) {
  // 128 px source, so it stays sharp at h-5/h-6 on 2x and 3x screens.
  return <img src={logoUrl} alt="Atlas BI" width={128} height={128} draggable={false} className={cn("shrink-0 select-none object-contain", className)} />;
}

let darkPref: boolean | null = null;
function ThemeToggle() {
  const [dark, setDark] = useState(() => darkPref ?? (darkPref = !!window.matchMedia?.("(prefers-color-scheme: dark)").matches));
  useEffect(() => { darkPref = dark; document.documentElement.classList.toggle("dark", dark); }, [dark]);
  return (
    <Button size="icon" variant="ghost" onClick={() => setDark(!dark)} aria-label="Toggle theme" data-testid="button-theme">
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </Button>
  );
}

function Brand() {
  return (
    <span className="flex items-center gap-2">
      <Logo className="h-6 w-6" />
      <span className="text-[15px] font-semibold tracking-tight">Atlas</span>
    </span>
  );
}

/** Top-level shell: projects home and the new-analysis flow. */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1240px] items-center justify-between px-4 md:px-8">
          <Link href="/" data-testid="link-home"><Brand /></Link>
          <div className="flex items-center gap-1">
            <Link href="/ai"><Button size="sm" variant="ghost" data-testid="button-header-ai"><KeyRound className="mr-1 h-4 w-4" />AI key</Button></Link>
            <Link href="/new"><Button size="sm" data-testid="button-header-new"><Plus className="mr-1 h-4 w-4" />New analysis</Button></Link>
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1240px] px-4 py-8 md:px-8 md:py-10"><BackButton />{children}</main>
    </div>
  );
}

const NAV = [
  { href: "/", label: "Overview", icon: LayoutGrid, test: "overview" },
  { href: "/findings", label: "Findings & risks", icon: ListChecks, test: "findings" },
  { href: "/dashboards", label: "Dashboards", icon: BarChart3, test: "dashboards" },
  { href: "/ask", label: "Ask a question", icon: MessageSquareText, test: "ask" },
  { href: "/files", label: "Project folder", icon: FolderTree, test: "files" },
  { href: "/customize", label: "Customize", icon: SlidersHorizontal, test: "customize" },
  { href: "/ai", label: "AI models", icon: KeyRound, test: "ai" },
  { href: "/settings", label: "Settings", icon: Settings, test: "settings" },
];
const CUSTOMIZE = ["/customize", "/sources", "/pipelines", "/models", "/metrics"];

/** Shell for everything inside one analysis project. */
export function ProjectShell({ children }: { children: ReactNode }) {
  const [loc] = useLocation();
  const { ws, wsId } = useWs();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [loc]);
  const { data: dashes = [] } = useQuery<Dashboard[]>({ queryKey: wk(wsId, "dashboards"), enabled: !!wsId });
  const boards = [...dashes].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const isActive = (href: string) => href === "/" ? loc === "/" : href === "/customize" ? CUSTOMIZE.some((c) => loc.startsWith(c)) : href === "/dashboards" ? loc === "/dashboards" : loc.startsWith(href);
  const item = (n: typeof NAV[number]) => (
    <Link key={n.href} href={n.href} data-testid={`nav-${n.test}`}
      className={cn("flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors",
        isActive(n.href) ? "bg-sidebar-accent font-medium text-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground")}>
      <n.icon className="h-4 w-4 shrink-0" />
      <span className="truncate">{n.label}</span>
    </Link>
  );
  const company = ws?.company || ws?.name || "";
  const side = (
    <div className="flex h-full flex-col gap-5 overflow-y-auto py-4">
      <div className="flex items-center justify-between px-4">
        <Link href="~/" data-testid="link-home"><Brand /></Link>
        <ThemeToggle />
      </div>
      <div className="px-4">
        <Link href="~/" className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" data-testid="link-all-projects"><ArrowLeft className="h-3.5 w-3.5" />All projects</Link>
        <div className="eyebrow truncate">{company}</div>
        <div className="font-display mt-1 text-xl leading-tight" data-testid="text-sidebar-title">{ws?.title || ws?.name}</div>
      </div>
      <nav className="flex flex-col gap-0.5 px-2" aria-label="Project">
        {NAV.slice(0, 3).map(item)}
        {boards.length > 0 && (
          <div className="ml-[18px] mt-0.5 flex flex-col border-l pl-2">
            {boards.map((b) => (
              <Link key={b.id} href={`/dashboards/${b.id}`} data-testid={`nav-dashboard-${b.key || b.id}`}
                className={cn("truncate rounded px-2 py-1 text-[13px] transition-colors", loc === `/dashboards/${b.id}` ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>{b.name}</Link>
            ))}
          </div>
        )}
        <div className="mt-1" />
        {NAV.slice(3).map(item)}
      </nav>
      <div className="mt-auto px-4">
        <Link href={`~/new/${wsId}`}>
          <Button variant="secondary" className="w-full justify-start" data-testid="button-sidebar-new"><Plus className="mr-1.5 h-4 w-4" />New analysis for {company.split(" ")[0] || "company"}</Button>
        </Link>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-background">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 border-r bg-sidebar lg:block">{side}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute left-0 top-0 h-full w-72 border-r bg-sidebar">{side}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur lg:hidden">
          <Button size="icon" variant="ghost" onClick={() => setOpen(!open)} aria-label="Menu" data-testid="button-menu">
            {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </Button>
          <Logo className="h-5 w-5" />
          <span className="truncate text-sm font-semibold">{ws?.title || ws?.name || "Atlas"}</span>
        </header>
        <main className="mx-auto w-full min-w-0 max-w-[1400px] flex-1 px-4 py-6 md:px-8 md:py-8"><BackButton />{children}</main>
      </div>
    </div>
  );
}

export function PageHeader({ title, desc, actions }: { title: string; desc?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <h1 className="font-display text-[1.6rem] leading-tight md:text-[2rem]">{title}</h1>
        {desc && <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{desc}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 md:flex-nowrap">{actions}</div>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed p-8 text-center">
      <div className="text-sm font-medium">{title}</div>
      {children && <div className="mt-1 text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export function Stat({ label, value, sub, testId }: { label: string; value: ReactNode; sub?: ReactNode; testId?: string }) {
  return (
    <div className="surface p-4" data-testid={testId}>
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    ready: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400", published: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400", active: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400", pass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    needs_review: "bg-amber-500/10 text-amber-700 dark:text-amber-400", warn: "bg-amber-500/10 text-amber-700 dark:text-amber-400", blocked: "bg-amber-500/10 text-amber-700 dark:text-amber-400", rate_limited: "bg-amber-500/10 text-amber-700 dark:text-amber-400", no_credit: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    failed: "bg-red-500/10 text-red-700 dark:text-red-400", fail: "bg-red-500/10 text-red-700 dark:text-red-400", invalid: "bg-red-500/10 text-red-700 dark:text-red-400",
  };
  return <span className={cn("inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium", map[status] || "bg-muted text-muted-foreground")}>{status.replace(/_/g, " ")}</span>;
}
