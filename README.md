<p align="center"><img src="docs/assets/logo-256.png" width="128" height="128" alt="Atlas BI logo"></p>

# Atlas BI

<p>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-f4efe6?style=flat-square"></a>
  <img alt="CI" src="https://img.shields.io/badge/CI-typecheck%20·%20test%20·%20build-1c1915?style=flat-square">
  <img alt="Release" src="https://img.shields.io/badge/release-Windows%20installer%20on%20v%2A%20tags-8a7355?style=flat-square">
  <img alt="Docker" src="https://img.shields.io/badge/docker-node%2020%20·%20OCR-0b3d91?style=flat-square&logo=docker&logoColor=white">
  <a href="https://render.com/deploy"><img alt="Deploy to Render" src="https://img.shields.io/badge/deploy-Render%20free-46e3b7?style=flat-square"></a>
  <img alt="Windows" src="https://img.shields.io/badge/windows-NSIS%20%2B%20portable-0078d4?style=flat-square&logo=windows&logoColor=white">
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <img alt="Atlas BI. Drop in the documents. Get the analysis." src="docs/assets/hero-light.svg">
</picture>

Drop in spreadsheets, PDFs, slides, mail and scans. Press **Start**. Atlas reads them, names what they are, and builds dashboards whose numbers you can trace.

<img alt="Detect, classify, clean, extract, analyse, visualise" src="docs/assets/pipeline.svg">

## See it run

Real screens from a local run: a sales CSV and board minutes, then Start.

![Upload, the nine steps, dashboards, findings and Ask](docs/assets/demo.gif)

| Home | New analysis | Nine steps |
|---|---|---|
| ![Home](docs/assets/home.png) | ![New analysis](docs/assets/new-project.png) | ![Steps](docs/assets/steps.png) |
| Overview | Dashboard | Findings |
| ![Overview](docs/assets/overview.png) | ![Dashboard](docs/assets/dashboard.png) | ![Findings](docs/assets/findings.png) |
| Ask | Desktop on Linux | New charts (3.2) |
| ![Ask](docs/assets/ask.png) | ![Electron](docs/assets/electron-linux.png) | ![Charts](docs/assets/charts-3.2.png) |

The shell, navigation and Start flow are the ones this app already had. The drop zone now names a wider set of file types. Ask hides the chart when the answer is a passage from a document.

| Baseline v3.0.0 | This tree |
|---|---|
| ![Home before](docs/assets/before-home.png) | ![Home after](docs/assets/after-home.png) |
| ![New analysis before](docs/assets/before-new.png) | ![New analysis after](docs/assets/after-new.png) |

The header, project cards, form and Start button match. The cards list different analyses. The drop-zone line is the copy change: it now says spreadsheets, PDF, Word, slides, email, images and archives.

## What you get

| | |
|---|---|
| 📄 Any file | Content detection, not just the extension. A file that cannot be read is listed with the error. |
| 🏷️ A category | Detection, cleaning, extraction, a semantic model, analyses and a dashboard template. See [docs/categories.md](docs/categories.md). |
| 📊 Dashboards | Executive overview, one board per area, plus segments and cohorts when a customer and a date exist. |
| 🎨 Charts | 16 chart types including scatter, heatmap, funnel, treemap, gauge, waterfall, map, combo, radar and forecasts. A recommendation engine picks the ones your data supports and says why. |
| 🔎 Findings | Quality, Pareto, period change, seasonality, a forecast band, and gaps between invoices and payments. |
| 💬 Ask | Metric questions, a closed `SELECT`, or a cited passage. No AI key required for the first two. |
| 🔐 Public | Each browser sees only its own projects. Private AI URLs are blocked. |

## File types

| Family | Read | Tables |
|---|---|---|
| CSV, TSV, pipe, semicolon, Latin-1 | yes | yes |
| XLSX, XLSM, XLSB, XLS, ODS | yes | yes, including a header that is not row 1 |
| JSON, NDJSON, YAML, XML, Parquet | yes | yes |
| HTML, MHTML, DOCX, ODT, RTF, PPTX | yes | yes when a grid is present |
| PDF text and PDF with a positioned grid | yes | yes when words line up |
| PNG, multi-page TIFF, HEIC, scanned PDF | OCR | when the words form a grid |
| EML, MSG, ZIP | yes | attachments and members are read on their own |
| Legacy DOC, PPT | only if LibreOffice is installed | otherwise a clear error |

## How it is put together

```mermaid
flowchart LR
  upload[Upload] --> detect[Detect type]
  detect --> classify[Classify]
  classify --> clean[Clean]
  clean --> extract[Extract]
  extract --> model[Semantic model]
  model --> boards[Dashboards and findings]
  boards --> ask[Ask]
```

```mermaid
flowchart TB
  browser[Browser cookie] --> api[Express]
  api --> queue[In-process queue]
  queue --> sqlite[(SQLite)]
  queue --> files[Files on disk]
  api --> s3[Optional object storage]
```

## Quick start

<details>
<summary><b>Windows installer</b></summary>

A version tag `v*` builds NSIS and portable executables on a Windows runner. The workflow rebuilds `better-sqlite3` for Electron and copies a portable Tesseract (Apache-2.0) into the app. Poppler is GPL and is not bundled, so text-layer PDFs still need Poppler on the PC. That installer was not executed on Windows in the environment that prepared this tree. Data is stored under the OS app-data folder. One local user, no sign-in gate.

</details>

<details>
<summary><b>Docker</b></summary>

```bash
docker compose up --build
```

Open http://localhost:5000. The image includes Tesseract, Poppler and ImageMagick. It does not include LibreOffice.

</details>

<details>
<summary><b>Render, one click</b></summary>

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy)

Use the `render.yaml` blueprint. Free plan, one instance, no disk. Set nothing else and each browser is isolated. Without `S3_*`, data is wiped when the service sleeps. See [SECURITY.md](SECURITY.md).

</details>

<details>
<summary><b>From source</b></summary>

```bash
npm install
npm run dev
```

Open http://localhost:5000. Node 20 or newer. For PDF and OCR: `tesseract-ocr`, `poppler-utils`, `imagemagick`.

</details>

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5000` | HTTP port |
| `ATLAS_DATA_DIR` | `./atlas-data` | Database, uploads, project folders |
| `ATLAS_MASTER_KEY` | generated file | Encrypts AI keys |
| `ATLAS_SESSION_SECRET` | falls back to the master key | Signs the browser cookie |
| `ATLAS_PUBLIC` | off locally, on in `render.yaml` | One owner per browser |
| `ATLAS_SEED_DEMO` | on for the local owner | Northwind sample |
| `ATLAS_MAX_UPLOAD_MB` | 64, or 32 on the blueprint | Upload cap |
| `ATLAS_MAX_MODEL_ROWS` | 20000 | Rows kept for charts |
| `ATLAS_STREAM_BYTES` | 4000000 | Above this, CSV is streamed |
| `ATLAS_OCR_MAX_PAGES` | 8 | OCR page cap |
| `ATLAS_OCR_LANG` | `eng` | Tesseract language |
| `ATLAS_ALLOW_PRIVATE_AI` | off | Permit a local model URL |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | unset | Copy the database to object storage |
| `DATABASE_URL` | unset | `file:` path for the SQLite file. A Postgres URL is not used |

Full list: [`.env.example`](.env.example).

## FAQ

**Does it need an AI key?** No. Rules classify, extract and answer common questions. A key improves wording when you add one.

**Will one visitor see another's projects?** Not when `ATLAS_PUBLIC=1`. The cookie is the boundary.

**What happens to a huge CSV?** Rows above the stream threshold are totaled exactly and charted as monthly buckets. A million-row file stayed near 140 MB in the recorded run. See [docs/performance.md](docs/performance.md).

**What if the file is junk?** The document is marked failed and the message is shown. The rest of the upload continues.

## Roadmap

- A Windows installer that has been clicked on a real PC
- Richer scanned-table OCR
- Optional Postgres for the document store

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security reports go to [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

---

## More detail

**Drop in your business documents. Get a complete, evidence-backed analysis with interactive dashboards.**

Atlas BI is a self-hosted business intelligence web app built for people who are not technical. Upload any mix of spreadsheets, exports, PDFs, Word files, scanned invoices and phone photos, optionally add a short note about each one, and press **Start**. Atlas works out what each document is, reads it (using Tesseract OCR for scans and photos), cleans it, connects the documents to each other and builds:

- an **executive overview** plus one dashboard per business area it finds (sales, customers, pipeline, cash flow, marketing, spend, workforce, utilisation, payroll, skills…) and a **data health** dashboard
- **findings** flagged as Risk, Watch, Good or Fact, each one showing its value, how it was calculated, how many records it uses and which documents it came from
- a **structured project folder** containing the originals, extracted text, cleaned data, every dashboard as offline HTML, the findings and the data checks

Recorded numbers come from the rows. A forecast is labelled as a projection and includes a band. If the data cannot support a statement, Atlas does not make it.

---

## Features

| Area | What you get |
|---|---|
| **Projects** | Unlimited analyses per company, each with its own title. A new analysis never deletes an earlier one and can copy settings from it. |
| **Ingestion** | CSV, Excel (.xlsx/.xls), JSON, PDF (text or scanned), Word (.docx), PNG/JPG photos. Local number and date formats, multiple currencies. |
| **OCR** | Tesseract with image clean-up (grayscale, deskew, sharpen). OCR confidence is recorded for every document. |
| **Autopilot (9 steps)** | Read → Recognise → Map columns → Clean → Reconcile names → Connect documents → Model → Find → Present |
| **Reconciliation** | Merges spelling variants such as "Rossi Ufficio" / "Rossi Ufficio S.p.A.", "Müller" / "Mueller", "Van der Berg" / "VanderBerg" and "Supply" / "Supplies", with a guard against false merges like "Karen Garcia" / "Susan Garcia". |
| **Semantic layer** | One governed definition per metric (sums, distinct counts, ratios recomputed at every level and never averaged), with FX conversion to a reporting currency. |
| **Dashboards** | KPIs with period-over-period change, area, line, bar, stacked, pie and table widgets, plus scatter/bubble, heatmap, funnel, treemap, gauge, waterfall, map (offline world and US states), bar + line combo and radar charts, and trend lines with a forecast band. Date presets anchored to your data, a filter for every key field, "+ Filter" for any other field, and click-to-filter on charts. Edit mode lets you add, remove and resize widgets. |
| **Chart engine** | Profiles every field and picks charts by intent (trend, comparison, ranking, composition, distribution, correlation, flow, variance, place, progress). Each chart carries a "why this chart" note. The widget editor lists suggested types, explains when data cannot support a type, and keeps settings when you switch. |
| **Colours** | Vibrant 12-colour palette for light and dark themes, sequential and diverging scales, and Classic, Pastel and Colour-blind safe presets per dashboard or widget. |
| **Evidence** | At the bottom of every dashboard: a findings table, "What's on this dashboard" (each metric's definition and sources) and the underlying data. |
| **Export & share** | Download a PDF report of a dashboard or the whole project (cover, executive summary, every chart as vector graphics, findings with their calculation, appendix; A4 or Letter). Export any dashboard as a single offline HTML file that recalculates locally, or issue and revoke a share link. Download the whole project folder as a zip. |
| **Ask a question** | Plain-language questions ("Top 10 customers by revenue") answered with the same calculations as the dashboards. Common questions work without an AI key. |
| **Bring your own AI key** | Optional. Paste a key and Atlas detects the provider, lists its models, offers a Test button and picks the best model per task. Supported: OpenAI, Anthropic, Google Gemini, Mistral, Cohere, DeepSeek, xAI, Groq, Perplexity, OpenRouter, Together, Fireworks, Cerebras, NVIDIA NIM, Hugging Face, AWS Bedrock, and any OpenAI-compatible server (Ollama, LM Studio, vLLM, LiteLLM, Azure AI Foundry…). Keys are encrypted at rest (AES-256-GCM envelope encryption). |
| **Design** | Light (ivory and ink) and dark (navy and brass) themes, responsive down to phone width. |

A demo company, **Northwind Trading Co.**, is created on first run from the 16 sample files in [`seed/`](seed/): sales exports in three formats, CRM, pipeline, ads, a bank statement, scanned and photographed invoices, an HR roster, timesheets and payroll.

---

## Quick start

### Option A: Docker (recommended, includes the OCR tools)

```bash
git clone https://github.com/<your-username>/atlas-bi.git
cd atlas-bi
docker compose up --build
```

Open **http://localhost:5000**. Data is kept in the `atlas-data` Docker volume.

### Option B: Run with Node.js

**Requirements**

- Node.js 20 or newer
- System tools used for PDFs and OCR:

| OS | Install command |
|---|---|
| Ubuntu / Debian | `sudo apt install tesseract-ocr poppler-utils imagemagick` |
| macOS (Homebrew) | `brew install tesseract poppler imagemagick` |
| Windows | Install [Tesseract](https://github.com/UB-Mannheim/tesseract/wiki), [Poppler](https://github.com/oschwartz10612/poppler-windows/releases) and [ImageMagick](https://imagemagick.org/script/download.php#windows), then add them to `PATH` |

Without these tools, spreadsheets, CSV, JSON and Word files still work; only scanned PDFs and images cannot be read.

**Development** (hot reload):

```bash
npm install
npm run dev
```

**Production**:

```bash
npm install
npm run build
npm start          # serves the app and API on PORT (default 5000)
```

Open **http://localhost:5000**.

### Configuration

Copy `.env.example` to `.env`, or set these as environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5000` | HTTP port |
| `ATLAS_DATA_DIR` | `./atlas-data` | Where the database, uploads and project folders are stored |
| `ATLAS_MASTER_KEY` | auto-generated in `ATLAS_DATA_DIR/master.key` | Encrypts saved AI provider keys. Set it explicitly in production and keep it secret. |

---

## Using Atlas

1. Click **New analysis**.
2. Enter the company name. Optionally say what the analysis should answer, or pick a suggested question.
3. Drop in your documents. For each one you can type a short note such as "UK wholesale invoices" (optional).
4. Press **Start analysis** and watch the 9 steps run.
5. Explore the **Overview** (summary, headline numbers, what needs attention, what is going well), the **Dashboards**, **Findings & risks**, **Ask a question** and the **Project folder**.
6. To change anything Atlas decided (column matches, merges, metrics, dashboards), open **Customize**. This step is optional.

### Project folder layout

```
atlas-data/projects/<Company>/<Project title> (<id>)/
  01_documents/<Area>/    originals, sorted by recognised business area
  02_extracted/<doc>/     OCR or parsed text and tables
  03_data_models/         cleaned, reconciled tables (CSV) + metric definitions (JSON)
  04_dashboards/          each dashboard as a standalone offline HTML file
  05_findings/            findings.csv and findings.md, with sources
  06_quality/             document inventory and build checks
  README.md               what is in the folder and how it was produced
  project.json            project metadata
```

---

## Tech stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, shadcn/ui, Recharts, TanStack Query, wouter (hash routing)
- **Backend:** Node.js, Express, TypeScript, SQLite (better-sqlite3) as an embedded JSON document store, multer for uploads
- **Document parsing:** SheetJS (Excel), mammoth (Word), Poppler `pdftotext` / `pdftoppm` (PDF), Tesseract (OCR), ImageMagick (image clean-up)
- **Export:** a self-contained HTML runtime using Chart.js and the same calculation engine as the app (`shared/engine.ts`)

## Repository structure

```
client/          React web app (pages, components, theme)
server/          API, ingestion, OCR, ETL, autopilot, findings, project folders, AI providers
  autopilot.ts   the 9-step analysis
  domains.ts     business areas: fields, synonyms, metrics, dashboards
  etl.ts         column mapping, cleaning, name reconciliation
  findings.ts    risk / watch / positive / fact checks with evidence
  folder.ts      structured project folder writer
  ingest.ts      file readers and OCR
  ai.ts          bring-your-own-key provider detection and routing
shared/          types and the calculation engine shared by server, client and exports
export/          runtime for offline HTML dashboard exports
script/          production build script
seed/            demo documents for Northwind Trading Co.
docs/            full software design document
```

## API overview

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/projects` | List projects |
| `POST` | `/api/projects` | Create a project (multipart: `files`, `hints`, `company`, `goal`, `name`, `currency`, `copyFrom`) and start the analysis |
| `DELETE` | `/api/projects/:id` | Delete a project and its folder |
| `GET` | `/api/analysis-steps` | Names of the autopilot steps |
| `GET`/`PATCH` | `/api/ws/:id/project` | Project summary, KPIs, findings, documents, links; rename |
| `POST` | `/api/ws/:id/documents` | Add documents to an existing project |
| `POST` | `/api/ws/:id/analyze` | Re-run the analysis |
| `GET` | `/api/ws/:id/findings?dashboard=` | Findings (optionally for one dashboard) |
| `GET` | `/api/ws/:id/dashboards/:did/export` | Offline HTML export |
| `GET` | `/api/ws/:id/folder`, `/folder/zip` | Project folder tree and zip download |

## Documentation

The full architecture, design review, AI provider hub and v3 autopilot design are in [`docs/software-design.md`](docs/software-design.md).

## Public hosting (Render free)

[`render.yaml`](render.yaml) is a Docker web service on the free plan. The disk is ephemeral. Set `ATLAS_MASTER_KEY` and `ATLAS_SESSION_SECRET` (the blueprint generates them). `ATLAS_PUBLIC=1` gives each browser its own projects. Optional `S3_*` variables copy the SQLite file to object storage; without them, data disappears when the service sleeps or is redeployed. Upload size, OCR pages and in-memory rows are capped for about 512 MB RAM. There is no separate worker.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy)

After you publish the GitHub repository, use Render's Blueprint flow on that repo. The button above opens Render; connect the repo that contains this `render.yaml`.

## Windows app

`desktop/main.cjs` starts the same server for one local user, with data under the OS app-data folder and higher limits. Two Windows files are produced on a Windows runner when a version tag such as `v3.2.0` is pushed (`.github/workflows/release.yml`): `AtlasBI-Setup-<version>.exe` (installer) and `AtlasBI-portable.exe` (no install). That job rebuilds native modules for Electron and runs `desktop/bundle-tesseract.cjs`, which downloads a pinned, checksum-verified Tesseract (Apache-2.0) and Poppler (GPL, run as separate programs, licence and source link included) and copies only the files the app needs. If either download fails, the app is still built, only without OCR or PDF tools. A failed packaging step uploads its log as a `windows-build-logs` artifact. The installer is not code-signed, so Windows SmartScreen shows a warning: choose More info, then Run anyway. The app has been run on Wine but not yet on a real Windows machine. On Linux the same shell was launched under Xvfb; the window is `docs/assets/electron-linux.png`.

### Automatic updates

The installed app (the NSIS installer, not the portable exe) updates itself from this repository's GitHub Releases. About 8 seconds after it starts, and again every 6 hours, it asks GitHub for `latest.yml`. A newer version downloads in the background (only the changed blocks, from the `.blockmap`), and a small dialog says **"Atlas BI X is ready, restart to update"** with *Restart now* and *Later*; if you choose Later the update installs when you quit. **Help > Check for updates…** checks on demand. Being offline, rate limits or a release without update files are logged quietly and never interrupt the app. The portable exe and development runs never update themselves.

- `desktop/updater.cjs` holds the logic (it uses `electron-updater`, a runtime dependency); `publish:` in `desktop/electron-builder.yml` points at `abhishek6966/Atlas-BI`.
- The release workflow builds with `--publish never` and uploads `AtlasBI-Setup-<version>.exe`, its `.blockmap` and `latest.yml` as release assets. A release must be published (not a draft or pre-release) for installed apps to see it.
- The app is unsigned, so there is no signature check on updates (electron-updater only checks the publisher when `win.publisherName` is set). Anyone who can publish to the repository can ship an update; protect the repository accordingly. Windows SmartScreen may still warn on the first manual install.
- Versions up to 3.2.0 have no updater: install 3.2.1 once by hand; from then on updates arrive by themselves.
- Set `ATLAS_NO_UPDATE=1` to turn the check off.

## Categories and further reading

- [docs/categories.md](docs/categories.md) — detection, cleaning, extraction, model, analyses and dashboards for each category
- [docs/performance.md](docs/performance.md) — what is streamed, and a determinism check
- [SECURITY.md](SECURITY.md) — isolation, SSRF, archives

## Limitations

- Document recognition and column matching are rule-based unless an AI key is connected. Every recorded number comes from the calculation over the rows. Forecast sentences are marked as projections and include a residual band.
- OCR quality depends on scan quality. Low-confidence documents are flagged. Legacy `.doc` and `.ppt` need LibreOffice (`soffice`) on the machine; the default Docker image does not include it.
- Name merging is deliberately conservative. Remaining duplicates can be merged, and wrong merges split, in Customize.
- FX conversion uses one rate per currency (period average or closing), set in Settings.
- Large files are totaled exactly and charted from monthly and category buckets, not from every raw row.
- On a public deploy, isolation is a signed browser cookie, not an account system. Clearing cookies or a restart without object storage drops access to those projects.
- Ask will run only a closed `SELECT` shape (count, sum or avg, one equality filter, optional group and limit). It will not execute arbitrary SQL.

## License

[MIT](LICENSE)
