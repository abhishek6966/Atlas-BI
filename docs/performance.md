# Performance

Measured on the build machine while developing (Linux, Node 22), not on a Render free instance. Render free is about 512 MB RAM and 0.1 CPU, so the same files will be slower there. Limits in `server/config.ts` keep a free-tier process inside that memory.

| Case | What happened |
|---|---|
| 1,000,000-row CSV (`date,customer,amount`, six customer names) | `npx tsx script/bench-million.ts` on this machine: **1.9 s**, peak RSS **140 MB**, exact sum **250,500,000**, 72 monthly buckets. Under the 512 MB free-tier ceiling. |
| 48-row sales CSV, full analysis twice | Both runs produced the same finding titles. Wall time about 0.12 s for the pair in `test/robustness.test.ts`. |
| Files under `ATLAS_STREAM_BYTES` (default 4 MB) | Parsed fully with Papa Parse and stored as rows. |
| Files over that size | Streamed. Totals are exact. Charts use month and category buckets instead of one row per record. |
| OCR | One page at a time. Default cap is 8 pages (80 in the desktop app). The page image is deleted before the next page. |
| Archives | Compressed size and uncompressed size are both capped. A path that leaves the folder is skipped. |
| Model rows | Default cap 20,000 stored rows (100,000 on desktop). |

A 1,000,000-row CSV is the streaming path. It is not loaded as a million JSON rows in SQLite. Expect a single pass over the file, then a small model. On a free instance, keep the upload under `ATLAS_MAX_UPLOAD_MB` (32 on the Render blueprint, 64 if you do not set it).

Re-run the robustness test to confirm determinism:

```bash
npx tsx --test test/robustness.test.ts
```
