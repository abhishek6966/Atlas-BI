import { formatValue } from "@shared/engine";
export { formatValue };
export const fmtInt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US"));
export const fmtDate = (s?: string) => (s ? new Date(s).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
export const fmtBytes = (b: number) => (b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
export const pct = (n: number) => (n * 100).toFixed(n < 0.1 ? 1 : 0) + "%";
