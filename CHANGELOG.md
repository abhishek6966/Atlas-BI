# Changelog

## 3.2.0 (charts)

- Nine new chart types: scatter/bubble, heatmap, funnel, treemap, gauge, waterfall (contribution, budget-vs-actual variance, period change), map (offline world countries and US states), bar + line combo, and radar. Line and area charts can show a trend line and a 3-period forecast with a 95% band.
- A chart-recommendation engine (`shared/chartSelect.ts`) profiles each field (time, measure, currency/percent, category size, places, ordered stages, hierarchy, target/budget, IDs), scores how well each chart fits and what it shows, and picks a varied set without adding charts just for variety. Category boards keep their preferred visuals and get up to three extra charts; unknown data gets a fully designed board. Every chart records a one-line "why this chart" reason, shown as a tooltip on the title and in the evidence table.
- Widget editor: every type is available, with the fields each one needs (X/Y/size, rows × columns, stage order, target value or metric, waterfall mode, map field, trend/forecast toggles, combo line metric). Switching type carries settings across, an inline hint explains when the data cannot support a type, and a "Suggested" row lists what the engine recommends.
- More vibrant colours: 12 chart colours for light and dark themes, sequential and diverging scales (green good, red bad), and palette presets (Vibrant, Classic, Pastel, Colour-blind safe) per dashboard or per widget.
- PDF report: "Download PDF report" on every project and "Download PDF" on every dashboard, next to Export HTML. A print-optimised report (A4 or Letter) with a cover page, executive summary, KPI cards, every dashboard and chart as vector graphics with its "why this chart" note and legend, findings with how each was calculated, and an appendix (data quality, sources, data models, method). Page numbers, running header and footer, no chart split across pages, colours kept. In a browser it opens the print dialog ("Save as PDF"); the desktop app saves the PDF directly (printToPDF with a save dialog). `script/render-report.ts` renders and checks a report headlessly.
- Exported HTML dashboards print cleanly: a "Save as PDF" button, light colours, two-column layout, no split cards, full tables.
- New logo: in the app header, favicon and Apple touch icon, the Windows app, installer and uninstaller icons, the README and the hero images.
- Rate, percent and score columns in unknown tables are averaged instead of summed.
- Saved dashboards keep working unchanged; the exported HTML shows the new types as their nearest classic chart.

## 3.1.0 (build and packaging fixes)

- Release workflow: the Docker image builds on Debian bookworm (`libheif-plugin-libde265` does not exist there; `libheif1` already decodes HEIC). The Windows job logs each step, keeps going if one target fails, uploads the build log, and no longer needs a repository permission change.
- Windows app: bundles Tesseract and Poppler from pinned downloads, finds them (`where` instead of `which`), reads their CRLF output correctly, and names the installer `AtlasBI-Setup-<version>.exe`.
- HEIC files whose brand is `heix`, `hevc` or `hevx` are now recognised as images.
- Test fixtures write PDF objects in numeric order so the xref table is exact.

## 3.1.0

- Per-browser session isolation, rate limits, and a block on private AI base URLs.
- Content-based file detection. More formats: spreadsheets including ODS, presentations, email, HTML, XML, YAML, Parquet, RTF, archives. A file that cannot be read is listed with the error instead of failing the run.
- Duplicate files in one upload no longer rename the original.
- Text documents are classified by weighted clues. Minutes are not sent through the invoice extractor. Missing AI is not shown as a warning when the rule path succeeded.
- Category profiles state detection, cleaning, extraction, the semantic model, analyses and dashboard templates. Unknown tables get an inferred model.
- Large delimited files are streamed. Totals stay exact; charts use buckets.
- Findings add distribution, Pareto, period comparison, seasonality, a forecast band, retention of names, invoice-versus-payment and budget-versus-actual gaps.
- Ask answers metric questions, a closed SELECT shape, and passages from the documents with the file name attached.
- Render blueprint, Docker image notes, and a Windows desktop shell built on a Windows runner.

## 3.0.0

- Initial public baseline of Atlas BI.
