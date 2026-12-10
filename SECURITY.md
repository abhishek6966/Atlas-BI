# Security

Atlas BI is meant to be reachable by more than one person. Each browser gets its own signed session cookie. Projects, files and AI keys for that session are not listed or deleted for anyone else. Share links are the exception: a dashboard link works for anyone who has the unguessable token, until it is revoked.

## Reporting a vulnerability

Open a private security advisory on GitHub, or email the maintainer if the repository has no advisory form yet. Please do not file a public issue for an unfixed vulnerability.

## What we already refuse

- Custom AI base URLs that resolve to localhost, link-local, or private ranges, including the cloud metadata address. Redirects are checked again. Set `ATLAS_ALLOW_PRIVATE_AI=1` only when you intentionally use a local model such as Ollama.
- Uploads and AI calls are rate-limited per session.
- Zip members whose names leave the unpack directory are skipped.
- XML external entities are not expanded.
- A single bad file is stored as a failed document with the error text. It does not abort the other files.
- API keys are encrypted at rest. They are not written to logs.

## Production

Set `ATLAS_MASTER_KEY` and `ATLAS_SESSION_SECRET` yourself. On Render's free tier the disk is wiped when the service sleeps or is redeployed, so those secrets must live in the host's environment, not only in `atlas-data/master.key`.

The free blueprint turns on `ATLAS_PUBLIC=1`, which is the per-browser isolation mode. There is no shared demo workspace.
