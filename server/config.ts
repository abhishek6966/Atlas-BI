// Runtime limits. Defaults fit a public Render free instance (~512 MB, one
// process). Desktop mode and ATLAS_* env vars raise them for a local machine.

export interface Limits {
  desktop: boolean;
  singleUser: boolean;
  maxUploadMb: number;
  maxModelRows: number;
  streamBytes: number;
  ocrPages: number;
  ocrDpi: number;
  textChars: number;
  displayChars: number;
  jobConcurrency: number;
  uploadsPerHour: number;
  aiPerHour: number;
  apiPerMinute: number;
  archiveFiles: number;
  archiveDepth: number;
  archiveBytes: number;
  allowPrivateAi: boolean;
}

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export function limits(): Limits {
  const desktop = process.env.ATLAS_DESKTOP === "1";
  const singleUser =
    desktop ||
    process.env.ATLAS_SINGLE_USER === "1" ||
    (process.env.ATLAS_PUBLIC !== "1" && process.env.NODE_ENV !== "production");
  return {
    desktop,
    singleUser,
    maxUploadMb: num("ATLAS_MAX_UPLOAD_MB", desktop ? 1024 : 64),
    maxModelRows: num("ATLAS_MAX_MODEL_ROWS", desktop ? 500_000 : 250_000),
    streamBytes: num("ATLAS_STREAM_BYTES", 4_000_000),
    ocrPages: num("ATLAS_OCR_MAX_PAGES", desktop ? 80 : 8),
    ocrDpi: num("ATLAS_OCR_DPI", desktop ? 300 : 200),
    textChars: num("ATLAS_TEXT_CHARS", desktop ? 1_000_000 : 200_000),
    displayChars: 60_000,
    jobConcurrency: num("ATLAS_JOB_CONCURRENCY", 1),
    uploadsPerHour: num("ATLAS_UPLOADS_PER_HOUR", desktop ? 10_000 : 40),
    aiPerHour: num("ATLAS_AI_CALLS_PER_HOUR", desktop ? 10_000 : 40),
    apiPerMinute: num("ATLAS_API_PER_MINUTE", desktop ? 2_000 : 180),
    archiveFiles: num("ATLAS_MAX_ARCHIVE_FILES", desktop ? 200 : 40),
    archiveDepth: 4,
    archiveBytes: num("ATLAS_MAX_UNCOMPRESSED_MB", desktop ? 1024 : 200) * 1024 * 1024,
    allowPrivateAi: desktop || process.env.ATLAS_ALLOW_PRIVATE_AI === "1",
  };
}

export const LOCAL_OWNER = "owner_local";
