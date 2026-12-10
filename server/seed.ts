// Seeds two demo projects for one company by pushing the files in /seed through
// the exact same one-click autopilot a real user gets (no hand-written mappings).
import fs from "node:fs";
import path from "node:path";
import type { Workspace } from "@shared/schema";
import { DATA_DIR, list, newId, put } from "./db";

export function newWorkspace(input: Partial<Workspace> & { name: string }): Workspace {
  return {
    id: newId("ws"),
    name: input.name,
    industry: input.industry || "General",
    country: input.country || "United States",
    baseCurrency: (input.baseCurrency || "USD").toUpperCase(),
    timezone: input.timezone || "UTC",
    locale: input.locale || "en-US",
    fiscalYearStartMonth: input.fiscalYearStartMonth || 1,
    fxRates: input.fxRates || {},
    fxRateType: input.fxRateType || "average",
    aiPolicy: input.aiPolicy || "samples",
    aiMode: input.aiMode || "balanced",
    aiMonthlyTokenBudget: input.aiMonthlyTokenBudget ?? 2_000_000,
    createdAt: new Date().toISOString(),
  };
}

function seedDir() {
  return [path.resolve(process.cwd(), "seed")].find((p) => fs.existsSync(p));
}

const COMPANY = "Northwind Trading Co.";
const P1: [string, string][] = [
  ["shopify_orders_export.csv", "Online store orders (Shopify)"],
  ["SAP_VBRP_export_DE.csv", "EU distribution sales (SAP Germany)"],
  ["UK_wholesale_invoices.xlsx", "UK wholesale invoices"],
  ["crm_accounts.csv", "CRM customer list"],
  ["crm_opportunities.csv", ""],
  ["ads_platform_export.json", "Ads platform export"],
  ["bank_statement_2025_2026.csv", ""],
  ["invoice_staples_photo.png", "Phone photo of a supplier invoice"],
  ["invoice_fedex_scan.png", ""],
  ["invoice_wework_receipt.jpg", ""],
  ["invoice_aws_scanned.pdf", ""],
  ["invoice_dhl_uk.pdf", ""],
  ["invoice_adobe.docx", ""],
];
const P2: [string, string][] = [
  ["employees_roster.xlsx", "HR employee roster"],
  ["timesheets_jul_oct_2026.csv", ""],
  ["payroll_2026.xlsx", ""],
];

export async function seedDemo(force = false, ownerId = "owner_local"): Promise<Workspace | null> {
  if (!force && list<Workspace>("workspace").length) return null;
  const dir = seedDir();
  if (!dir) return null;
  // Imported lazily to avoid a require cycle (autopilot → routes helpers → seed).
  const { runAnalysis } = await import("./autopilot");
  const make = async (name: string, goal: string, files: [string, string][]) => {
    const ws = newWorkspace({ name, industry: "Wholesale & e-commerce", country: "United States", baseCurrency: "USD", timezone: "America/New_York", fxRates: { EUR: 1.08, GBP: 1.27, CAD: 0.73 } });
    ws.company = COMPANY;
    ws.ownerId = ownerId;
    ws.goal = goal;
    put("workspace", ws.id, ws);
    const pending = files.filter(([f]) => fs.existsSync(path.join(dir, f))).map(([f, hint]) => {
      const tmp = path.join(DATA_DIR, "uploads", `${newId("up")}_${f}`);
      fs.mkdirSync(path.dirname(tmp), { recursive: true });
      fs.copyFileSync(path.join(dir, f), tmp);
      return { path: tmp, name: f, mime: "", hint };
    });
    await runAnalysis(ws.id, pending);
    return ws;
  };
  const a = await make("", "How are sales, the pipeline and cash doing, and where are we spending?", P1);
  await make("", "Are our people well utilized, and what do they cost?", P2);
  return a;
}
