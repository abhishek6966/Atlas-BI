import { Switch, Route, Router, useParams } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { queryClient } from "./lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import { WsContext } from "@/lib/api";
import { AppShell, ProjectShell } from "@/components/Shell";
import type { Workspace } from "@shared/schema";
import Home from "@/pages/Home";
import NewProject from "@/pages/NewProject";
import ProjectHome from "@/pages/ProjectHome";
import Files from "@/pages/Files";
import Findings from "@/pages/Findings";
import Customize from "@/pages/Customize";
import Sources from "@/pages/Sources";
import SourceDetail from "@/pages/SourceDetail";
import Pipelines from "@/pages/Pipelines";
import Models from "@/pages/Models";
import Metrics from "@/pages/Metrics";
import Dashboards from "@/pages/Dashboards";
import DashboardView from "@/pages/DashboardView";
import Ask from "@/pages/Ask";
import AiProviders, { AppAiSettings } from "@/pages/AiProviders";
import SettingsPage from "@/pages/Settings";
import ReportView from "@/pages/Report";
import { MenuBridge } from "@/components/MenuBridge";

function ProjectRoutes() {
  return (
    <Switch>
      <Route path="/" component={ProjectHome} />
      <Route path="/dashboards" component={Dashboards} />
      <Route path="/dashboards/:id" component={DashboardView} />
      <Route path="/findings" component={Findings} />
      <Route path="/ask" component={Ask} />
      <Route path="/files" component={Files} />
      <Route path="/customize" component={Customize} />
      <Route path="/sources" component={Sources} />
      <Route path="/sources/:id" component={SourceDetail} />
      <Route path="/pipelines" component={Pipelines} />
      <Route path="/pipelines/:id" component={Pipelines} />
      <Route path="/models" component={Models} />
      <Route path="/metrics" component={Metrics} />
      <Route path="/ai" component={AiProviders} />
      <Route path="/settings" component={SettingsPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

/** Everything under /p/:pid runs against that project's workspace. */
function ProjectScope() {
  const { pid } = useParams<{ pid: string }>();
  const { data: workspaces = [], isLoading } = useQuery<Workspace[]>({ queryKey: ["/api/workspaces"] });
  const ws = workspaces.find((w) => w.id === pid) || null;
  return (
    <WsContext.Provider value={{ ws, setWsId: () => {}, workspaces }}>
      <ProjectShell>
        {isLoading ? <div className="p-8 text-sm text-muted-foreground">Loading project…</div>
          : !ws ? <div className="p-8 text-sm text-muted-foreground" data-testid="text-missing">This project no longer exists.</div>
          : <ProjectRoutes key={ws.id} />}
      </ProjectShell>
    </WsContext.Provider>
  );
}

/** The print-optimised report runs outside the app shell, inside its project's workspace. */
function ReportScope() {
  const { pid, dash } = useParams<{ pid: string; dash?: string }>();
  const { data: workspaces = [], isLoading } = useQuery<Workspace[]>({ queryKey: ["/api/workspaces"] });
  const ws = workspaces.find((w) => w.id === pid) || null;
  if (isLoading) return <div className="p-8 text-sm text-muted-foreground">Loading report…</div>;
  if (!ws) return <div className="p-8 text-sm text-muted-foreground" data-testid="text-missing">This project no longer exists.</div>;
  return (
    <WsContext.Provider value={{ ws, setWsId: () => {}, workspaces }}>
      <ReportView key={`${ws.id}-${dash || ""}`} dashboardId={dash} />
    </WsContext.Provider>
  );
}

function Root() {
  return (
    <Router hook={useHashLocation}>
      <MenuBridge />
      <Switch>
        <Route path="/report/:pid/:dash?" component={ReportScope} />
        <Route path="/p/:pid" nest component={ProjectScope} />
        <Route path="/ai"><AppShell><AppAiSettings /></AppShell></Route>
        <Route path="/new/:from?"><AppShell><NewProject /></AppShell></Route>
        <Route path="/"><AppShell><Home /></AppShell></Route>
        <Route><AppShell><NotFound /></AppShell></Route>
      </Switch>
    </Router>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Root />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
