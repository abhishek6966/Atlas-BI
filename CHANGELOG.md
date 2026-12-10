# Changelog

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
