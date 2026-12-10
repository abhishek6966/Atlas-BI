// In-process queue. One analysis at a time on a small instance, with a single
// retry when the failure looks like a restart or a locked database.
import type { Workspace } from "@shared/schema";
import { limits } from "../config";
import { get, list, put } from "../db";
import { runAnalysis, type PendingFile } from "../autopilot";

export function recoverInterrupted() {
  for (const ws of list<Workspace>("workspace")) {
    if (ws.status !== "analyzing") continue;
    const msg =
      "The analysis was interrupted because the server restarted. Open the project and choose Re-analyze.";
    ws.status = "failed";
    if (ws.analysis) {
      ws.analysis.error = msg;
      const step = ws.analysis.steps.find((s) => s.status === "running");
      if (step) {
        step.status = "failed";
        step.detail = msg;
      }
    }
    put("workspace", ws.id, ws);
  }
}

const queue: { wsId: string; files: PendingFile[]; attempt: number }[] = [];
let active = 0;

export function enqueueAnalysis(wsId: string, files: PendingFile[]) {
  queue.push({ wsId, files, attempt: 0 });
  void drain();
}

async function drain() {
  if (active >= limits().jobConcurrency) return;
  const job = queue.shift();
  if (!job) return;
  active += 1;
  try {
    await runAnalysis(job.wsId, job.files);
    const ws = get<Workspace>("workspace", job.wsId);
    const err = ws?.analysis?.error || "";
    if (
      ws?.status === "failed" &&
      job.attempt < 1 &&
      /interrupted|SQLITE_BUSY|database is locked|out of memory/i.test(err)
    ) {
      queue.push({ ...job, attempt: job.attempt + 1 });
    }
  } catch (e) {
    console.error("[jobs]", e);
    if (job.attempt < 1) queue.push({ ...job, attempt: job.attempt + 1 });
  } finally {
    active -= 1;
    setImmediate(() => void drain());
  }
}
