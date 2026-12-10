import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function binExists(name: string): Promise<boolean> {
  try {
    await run("which", [name]);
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
    return { stdout: String(r.stdout || ""), stderr: String(r.stderr || "") };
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
