import { useState } from "react";
import { FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { downloadReport } from "@/lib/report";

/** "Download PDF report": a one-click file in the desktop app, the print dialog ("Save as PDF") in a browser. */
export function PdfButton({ wsId, title, dashboardId, label = "Download PDF report", testId = "button-pdf-report" }: { wsId: string; title: string; dashboardId?: string; label?: string; testId?: string }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const saved = await downloadReport(wsId, title, dashboardId);
      if (saved) toast({ title: "PDF report saved", description: saved });
    } catch (e: any) {
      toast({ title: "Could not create the PDF", description: String(e?.message || e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="secondary" onClick={go} disabled={busy} data-testid={testId}>
      <FileDown className="mr-1.5 h-4 w-4" />
      {busy ? "Preparing PDF…" : label}
    </Button>
  );
}
