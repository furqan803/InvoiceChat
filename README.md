# InvoiceChat

InvoiceChat is a private workspace for invoices and supporting documents. Upload PDFs or photos, review and edit extracted invoice data, and query your archive with citations linking directly to the source page. The application uses bring-your-own API keys; no shared or trial key is included.

## Run locally (full stack)

Requirements: Docker Desktop (or Docker Engine with Docker Compose v2) and available ports `3000` and `8333`.

### macOS / Linux

```bash
cp .env.example .env
# Generate five distinct secrets, one per output line:
python3 -c 'import secrets; [print(secrets.token_urlsafe(32)) for _ in range(5)]'
# Paste them into .env for POSTGRES_PASSWORD, DB_API_PASSWORD, DB_WORKER_PASSWORD,
# JWT_SECRET, and KEY_ENCRYPTION_SECRET. Set distinct S3 credentials as well.
docker compose up --build -d
curl -fsS http://localhost:3000/api/health
```

### Windows (PowerShell)

```powershell
Copy-Item .env.example .env
# Generate five distinct secrets, one per output line:
python -c "import secrets; [print(secrets.token_urlsafe(32)) for _ in range(5)]"
# Paste them into .env for POSTGRES_PASSWORD, DB_API_PASSWORD, DB_WORKER_PASSWORD,
# JWT_SECRET, and KEY_ENCRYPTION_SECRET.
docker compose up --build -d
Invoke-RestMethod http://localhost:3000/api/health
```

Open **http://localhost:3000** and create an account. Docker Compose runs Next.js, FastAPI, PostgreSQL with `pgvector`, Redis, Celery worker and beat, and an authenticated S3-compatible SeaweedFS container. A one-shot migration container initializes the schema and dedicated API/worker database roles before dependent services start.

### Frontend UI only (without Docker)

To run just the Next.js web server locally (requires Node.js 20+; authentication and API actions require the backend stack):

```bash
cd frontend
npm ci
npm run dev
```

Then open **http://localhost:3000**.

## First run

1. In **Settings → AI Providers**, add an API key and select **Test connection**. Assign models for **Chat & answers**, **Vision & extraction**, and **Embeddings**. OpenAI and Google Gemini support all three tasks; Anthropic supports chat and vision; DeepSeek supports chat; **Custom (OpenAI-compatible)** supports any public HTTPS OpenAI-compatible endpoint.
2. Drop PDF, JPG, or PNG files onto **Documents**, browse from disk, or use **Take photo** on mobile. Limits are 20 MiB, 100 PDF pages, and 24 megapixels per image. Password-protected PDFs are rejected. If vision is unavailable, local Tesseract OCR is used as a fallback.
3. Review, filter, edit, or export extracted records in **Invoices**. Select individual invoices with checkboxes (or use the per-row download button) to export Excel-ready UTF-8 CSV reports including line items, or export all filtered invoices at once. Corrections update structured totals immediately.
4. Open **Chat** to upload files directly from the composer, automatically target the latest uploaded document (or switch to any document / all documents), and rename or delete saved conversations in History. Structured queries (`Total spend`, `How much did I spend this month?`, `Total spend for "Acme" in USD last month`, `Which vendor has the highest spend?`) run directly against the invoice register; content queries stream source-cited answers.
5. When switching embedding models, choose **Re-embed existing documents** so existing files remain searchable.
6. Use **Privacy & Data** to monitor verified storage deletion, purge workspace data, or permanently delete your account.

## Project structure

| Path | Purpose |
|---|---|
| `frontend/` | Next.js App Router, TypeScript, and same-origin streaming API proxy |
| `backend/api.py` | FastAPI application, request guards, and route registration |
| `backend/providers.py` | OpenAI, Anthropic, Gemini, DeepSeek, and custom OpenAI-compatible adapters |
| `backend/jobs.py` | Celery worker and beat schedule with durable PostgreSQL job claims |
| `backend/migrations/` | PostgreSQL + `pgvector` schema and Row-Level Security policies |
| `backend/tests/` | Unit tests, opt-in lifecycle integration test, and Playwright smoke check |

### Key routes

- `/`, `/login`, `/signup` — Document library and authentication
- `/invoices`, `/chat` — Invoice register and cited document Q&A
- `/settings/providers`, `/settings/privacy` — BYOK model settings and verified deletion controls
- `/api/health` — Database and Redis readiness check
- `/api/documents/{id}/source?page=1` — Owner-verified redirect to a 60-second signed source URL
- `/api/invoices/export?q=&currency=&start=&end=` — Filtered CSV export

## Security & production checklist

- Run behind HTTPS with `APP_ORIGIN=https://your-exact-domain` and `COOKIE_SECURE=true`.
- Use distinct, randomly generated secrets and keep PostgreSQL, Redis, FastAPI, and workers on a private network.
- Forward `/api` through Next.js with a 21 MiB body limit and response buffering disabled for SSE chat streams.
- Only set `TRUST_INGRESS_IP=true` when a trusted ingress overwrites `X-Real-IP` and the frontend port is not directly reachable.
- For external S3 / Cloudflare R2 storage, configure `S3_ENDPOINT`, `S3_SIGNING_ENDPOINT`, `S3_REGION`, `S3_AUTO_CREATE=false`, and remove the local `storage` service from your production Compose manifest.

## Tests

```bash
cd frontend && npm ci && npm run build && npm run typecheck

# Backend unit tests (Python 3.12+ recommended):
python -m venv .venv
.venv/bin/pip install -r backend/requirements-test.txt
cd backend && PYTHONPATH=. ../.venv/bin/pytest -q
```

For integration tests against a disposable PostgreSQL + Redis instance, run `python migrate.py` and set `TEST_API_DSN`, `TEST_WORKER_DSN`, and `TEST_REDIS_URL` before running `pytest`. For browser smoke tests against a running local stack, install Playwright and run `python backend/tests/browser_smoke.py`.
