import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function binExists(name: string): Promise<boolean> {
  try {
    // `which` does not exist on Windows; `where` is its equivalent there.
    await run(process.platform === "win32" ? "where" : "which", [name]);
    return true;
  } catch {
    return false;
  }
}

export async function runTool(
  cmd: string,
  args: string[],
  opts: { timeout?: number; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  try {
    const r = await run(cmd, args, {
      timeout: opts.timeout ?? 120_000,
      maxBuffer: opts.maxBuffer ?? 40 * 1024 * 1024,
    });
    // Windows builds of pdftotext and tesseract print \r\n. Everything downstream splits on \n.
    const unix = (v: unknown) => String(v || "").replace(/\r\n/g, "\n");
    return { stdout: unix(r.stdout), stderr: unix(r.stderr) };
  } catch (e: any) {
    const stderr = String(e?.stderr || "");
    const stdout = String(e?.stdout || "");
    const err = new Error(
      stderr.trim() || e?.message || `${cmd} failed`,
    ) as Error & { stdout: string; stderr: string; code: number };
    err.stdout = stdout;
    err.stderr = stderr;
    err.code = e?.code;
    throw err;
  }
}

export function toolMissing(name: string, apt: string, winget: string): string {
  return `${name} is not installed, so this file could not be read. On Linux: sudo apt install ${apt}. On Windows: winget install ${winget}. Spreadsheets, CSV, Word and text files still work without it.`;
}
