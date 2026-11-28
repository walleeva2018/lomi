# Document extraction & review

PDFs go in, an LLM extracts structured values, and a person reviews every value against the exact passage it came from. When a revised PDF arrives, reviews whose evidence didn't change carry over; only what changed goes back to the reviewer.

**Live demo: https://lomi-web.onrender.com** (Render free tier, from [render.yaml](render.yaml)). The first load can take **1–2 minutes**: the API sleeps when idle and has to wake up. After that it's fast.

The original brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md).

---

## Run it

Needs Docker Desktop (2024+) or Docker Engine with Compose 2.24+.

```sh
cp .env.example .env      # then set GEMINI_API_KEY (see below)
docker compose up
```

Open **http://localhost:8080**. That one command starts Postgres and Redis, applies migrations, seeds three sample documents, and starts the API, worker and UI. The seeded documents are extracted within about 30 seconds.

**Gemini API key**

- Get a free key at [Google AI Studio](https://aistudio.google.com/apikey) and put it in `.env` as `GEMINI_API_KEY=...`.
- **Reviewers:** for ease of testing, I've emailed a Gemini key to jobs@lomilabs.ai, if you'd rather not create your own.
- `.env` is git-ignored. Never commit a key or paste one into an issue or PR.
- No key? The stack still starts and documents show `Failed: GEMINI_API_KEY is not set`. Add the key, run `docker compose up -d worker`, and click **Retry**.

**Other notes**

- **Port taken?** Set `WEB_PORT`, `API_PORT`, `POSTGRES_PORT` or `REDIS_PORT` in `.env`.
- **Start over:** `docker compose down -v` wipes the database; the next `up` re-seeds.
- **Colima instead of Docker Desktop?** It needs two plugins once: `brew install docker-compose docker-buildx`, and add `{"cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"]}` to `~/.docker/config.json`.

### What to click first

1. **The document list.** Status, version and "N to review" per document. Anything failed or needing review sorts to the top.
2. **Open the lease.** Values on the left, the document text on the right with every quote highlighted. Approve one value and correct another.
3. **Open the market report.** `median_household_income` isn't in the document, so it's a **gap** with a reason, not a guess.
4. **Re-extraction.** On the invoice, approve all five values (correct one). Click **Upload new version** and choose `fixtures/documents/invoice-001.v2.pdf`. Exactly two values come back for review, `due_date` and `total_amount`, each showing its previous value. The other three are **Carried over**, including your correction. v1 stays in the version dropdown, read-only.

### Developing without Docker for the apps

```sh
pnpm install
docker compose up -d postgres redis
set -a; . ./.env; set +a     # the Prisma CLI reads DATABASE_URL from the shell
pnpm turbo run build --filter @lomi/db
pnpm --filter @lomi/db db:deploy && pnpm --filter @lomi/db db:seed
pnpm dev                     # api :3000, worker, web :5173
```

## Tests

```sh
pnpm check                   # lint + typecheck + unit tests, every package
pnpm test:integration        # needs Postgres: docker compose up -d postgres
```

No test calls the LLM: the worker tests use a fake model that answers from the real fixture text. CI ([ci.yml](.github/workflows/ci.yml)) runs everything and builds the Docker images.

- **core (25):** evidence across line breaks; made-up or paraphrased quotes rejected; normalisation; invoice v1 → v2 flags exactly the two changed fields although every offset moved.
- **worker (11):** full extraction; two racing runs give one set of values; dead worker recovered; Redis flush recovered; superseded results discarded; LLM and malformed-output failures are retryable.
- **api (22):** upload succeeds with Redis down; concurrent uploads never collide; duplicates 409; review rules; progress counts.
- **db (5), web (13), contracts (5):** constraints and seed; UI states and highlighting; request validation and field specs.

---

## Monorepo layout

pnpm workspaces + Turborepo ([turbo.json](turbo.json)).

```
apps/
  api/          Fastify HTTP API: uploads, reads, reviews. Writes to Postgres, then enqueues.
  worker/       BullMQ consumer: claims a version, extracts, commits. Plus the recovery sweep.
  web/          Vite + React review UI (nginx in Docker, which proxies /api).
packages/
  core/         Pure domain logic: evidence check, normalisation, "unchanged?" decision. No I/O.
  extraction/   PDF → text (unpdf), prompt, Gemini client behind a small LlmClient interface.
  db/           Prisma schema, migrations, seed, test helpers.
  contracts/    Types and zod schemas shared by API and UI; field specs per document type.
  config/       Shared tsconfig and ESLint config.
```

- **The trust rules live in `core`, with no I/O,** so the hallucination defence and carry-over rule are plain functions that are cheap to test thoroughly.
- **Only `extraction` knows the LLM provider.** Swapping models means implementing one interface.
- **API and worker are separate processes.** A slow or crashed extraction never blocks uploads or reviews.

## Data model

```
documents 1─* document_versions 1─1 version_files (PDF bytes)
                     │
                     ├─* extraction_runs      one per attempt: model, prompt, raw response, error, lease
                     │
                     └─* extracted_values     UNIQUE (version_id, field)
                              │   └─ previous_value_id ──▶ same field in the previous version
                              └─* reviews     append-only; carried_from_review_id ──▶ original review
```

- **A version is the unit of extraction:** `queued → extracting → extracted | failed`, or `superseded` if replaced while in flight. Each version keeps its own parsed text, so its evidence offsets stay valid forever.
- **One value row per expected field,** including gaps (`value = null` plus a reason). Evidence is the exact substring of the text plus offsets.
- **Reviews are append-only; a correction sits beside the value.** The extracted value is never overwritten.
- **Nothing is deleted** (`ON DELETE RESTRICT`). PDFs live in Postgres, so it is the only durable store.

| Constraint | Guarantees |
|---|---|
| `UNIQUE (version_id, field)` | Extracting twice can't duplicate values |
| Partial unique index: one `queued`/`running` run per version | Two workers can't extract the same version |
| `UNIQUE (document_id, version)` + row lock on the document | Concurrent uploads get distinct version numbers |

## How extraction is coordinated

**Redis only carries work; Postgres is the source of truth.** The API commits the version to Postgres, then enqueues a job (`jobId = versionId`, best effort, capped at 1s). The worker claims the version under a row lock, takes a 30s lease that it renews every 10s, calls Gemini, validates, and commits values and carried reviews in one transaction. A sweep at startup and every 15s repairs anything Redis lost.

| Failure | Outcome |
|---|---|
| Redis down during upload | Upload still returns 202; the sweep enqueues it later. |
| Worker killed mid-extraction | The lease lapses, the sweep re-queues the version, and it's extracted again (≤ about 45s). |
| `FLUSHALL` + restart | The startup sweep re-enqueues every `queued` version from Postgres. |
| Same job delivered twice | Same `jobId` is a no-op; the claim lock makes a racer skip; unique constraints are the backstop. |
| LLM error, malformed output, unreadable PDF | Version is `failed` with the reason and a **Retry** button. |
| Stale worker tries to commit | The commit re-checks its run is still live; if not, the result is discarded. |

Every run stores its prompt and the raw response (or error).

**Hallucination defence.** For each field the model returns a value and a quote. The value is kept only if the quote appears **verbatim** in the text (whitespace-tolerant) and the normalised value is **stated in that quote**. Otherwise the field becomes a gap with the reason.

**What "unchanged" means.** A value keeps its previous review when the **normalised value is equal** and the **evidence is the same**: the quotes match after whitespace normalisation, or the old quote still appears verbatim in the new text. Position is ignored, so added paragraphs that shift every offset don't matter. Only reviewed values carry over; everything else goes back to review with its previous value shown.

## Decisions the brief left open

| Decision | Choice | Why |
|---|---|---|
| Correction replaces or sits beside the value? | **Beside**, append-only reviews | Keeps what the model said vs what the reviewer decided, with full history. |
| New version while the previous is extracting | **Supersede**; the old result is discarded | It has no reviews yet, so nothing is lost and no LLM call is wasted on it. |
| Store parsed text or re-parse? | **Store per version** | Offsets must stay valid against the exact text they came from. |
| Which versions can be reviewed? | **Only the current, extracted one** | A review on an old version would never reach the new one. |
| Same file uploaded again | **409** by sha256 | Stops a double-click from costing an LLM call. |
| Live updates | **Poll every 2s, only while something is active** | Simpler than SSE/WebSockets, costs nothing when idle. |
| LLM | **Gemini** with a JSON response schema | Schema-constrained output; consistency comes from validation. |

## API

| Method & path | Notes |
|---|---|
| `GET /documents` | List with status, last error, progress |
| `POST /documents` | Multipart `type`, `file`, optional `title`. **202.** PDF checked by magic bytes, ≤10 MB |
| `POST /documents/:id/versions` | Multipart `file`. **202.** 409 if identical to the latest |
| `POST /documents/:id/retry` | Re-queue a failed current version |
| `GET /documents/:id[?version=N]` | Version, text, values with evidence, reviews, previous values |
| `GET /documents/:id/progress` | `{ total, pending, approved, corrected, carriedOver }` |
| `GET /documents/:id/file[?version=N]` | The original PDF |
| `POST /values/:id/review` | `{"action":"approve"}` or `{"action":"correct","value"}`, optional `note` |

Errors are always `{ "error": { "code", "message" } }`.

## Known limitations

- **Evidence is often a whole sentence,** so an edit anywhere in it sends the value back for review. That errs on the safe side.
- **The "stated in its evidence" check** can't tell 4.2 from 4.9 when both are in the quote; the human review is the defence there.
- **Text-only PDFs.** Scanned PDFs fail with "no extractable text"; there's no OCR.
- **Recovery waits for the lease:** about 45s after a crash, not instantly.

## Cut for time, and what I'd do next

- **Automatic retry with backoff** for transient LLM errors (429/503). Today every failure needs a manual Retry.
- **Auth and users.** Reviews aren't attributed to anyone, and the public demo has no upload cap.
- **A PDF view with highlights,** instead of highlighting the parsed text.
- **Slim images** with `turbo prune` and a production install (today about 1.3 GB).
- **Cost and quality tracking:** tokens per run, prompt versions, an evaluation set over the fixtures.
- **Browser end-to-end tests** (Playwright).

## At 10,000 documents

- **Files to object storage** with signed-URL uploads; Postgres keeps the key and sha256.
- **The sweep stops scanning everything:** only versions queued longer than a threshold, in batches, on one worker.
- **Throughput follows LLM rate limits:** BullMQ rate limiting per provider quota, autoscale on queue depth, batch API for backfills.
- **Pagination and filters** on lists; progress counters kept on the version instead of `GROUP BY`.
- **Chunked extraction** for large documents, still validated against the full text.
- **Observability:** latency, failure rate by type, gap rate per field, cost per document.
- **Cross-document review queues** ("everything pending, oldest first").
