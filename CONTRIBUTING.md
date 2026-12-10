# Contributing

Atlas BI is MIT licensed. Issues and pull requests are welcome.

## Development

```bash
npm install
npm run dev
```

The app listens on port 5000. PDF and OCR need Poppler, Tesseract and ImageMagick on the PATH. Without them, spreadsheets and text files still work.

## Checks

```bash
npm run lint
npm run check
npm test
```

Tests live under `test/` and mirror the pipeline: classification, parsers, security, and fuzz cases. A new category is a JSON file in `server/profiles/`. See [docs/categories.md](docs/categories.md).

## UI

Do not redesign pages, navigation, or the create → upload → Start → nine-step → dashboards flow. New results should show up through the existing findings, dashboards, sources and Ask views.

## Desktop and Render

Windows installers are built on a Windows runner from a version tag. See `.github/workflows/release.yml`. Render uses `render.yaml` at the repository root.
