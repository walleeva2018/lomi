# Document extraction & review

PDFs go in, an LLM extracts structured values, and a person reviews every value against the exact passage it came from. When a revised PDF arrives, reviews whose evidence didn't change carry over; only what changed goes back to the reviewer.

The original brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md).

---

## Run it

Requirements: Docker with Compose 2.24+ (Docker Desktop 2024+, or Colima, see [below](#running-on-colima)), and a Gemini API key.

```sh
cp .env.example .env      # then set GEMINI_API_KEY
docker compose up
```

Open **http://localhost:8080**.

That one command builds the images, starts Postgres and Redis, applies migrations, seeds version 1 of the three fixture documents, and starts the API, worker and UI. The worker picks up the seeded documents on its own; they're extracted within about 30 seconds.

- **No key?** The stack still starts. Documents show `Failed: GEMINI_API_KEY is not set`. Add the key, run `docker compose up -d worker`, and click **Retry**.
- **Port taken?** Override any of them: `WEB_PORT=8081 API_PORT=3001 POSTGRES_PORT=5433 REDIS_PORT=6380 docker compose up` (or set them in `.env`).
- **Start over:** `docker compose down -v` wipes the database; the next `up` re-seeds.

### What to click first

1. **The document list.** Each row shows status, current version and "N to review". Anything failed or needing review sorts to the top.
2. **Open the lease.** Values on the left, the document text on the right with every quote highlighted. Hover a value to jump to its quote. Approve one; correct another (a value is required, a note is optional).
3. **Open the market report.** `median_household_income` is not in the document, so it's a **gap** with a reason, not a guess. Use **Confirm gap**.
4. **Re-extraction.** Open the invoice, approve all five values (correct one, for good measure). Click **Upload new version** and choose `fixtures/documents/invoice-001.v2.pdf`. When it finishes, exactly two values need review, `due_date` and `total_amount`, each showing its previous value and review. The other three show **Carried over**, including your correction. The version dropdown shows v1 unchanged and read-only.

### Running on Colima

Docker Desktop needs nothing extra. On Colima, install the Compose and BuildKit plugins and tell Docker where Homebrew put them:

```sh
brew install colima docker docker-compose docker-buildx
colima start --cpu 4 --memory 6
# ~/.docker/config.json:
#   { "cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"] }
```

### Deploying to Render (free)

[render.yaml](render.yaml) is a Render Blueprint for the whole stack on free plans: in Render, **New → Blueprint**, pick the repo, and paste a `GEMINI_API_KEY` when asked (it's stored in Render, never in the repo). The first build takes about 5–10 minutes.

| Resource | What it runs |
|---|---|
| `lomi-web` (static site) | The UI. Rewrites `/api/*` to the API's public URL. |
| `lomi-api` (Docker web service) | [docker/start-all.sh](docker/start-all.sh): migrations and seed, then the API and the worker in one container. If either process dies, the container exits and Render restarts it. |
| `lomi-db` (Postgres) | System of record. |
| `lomi-redis` (Key Value, `noeviction`) | BullMQ. |

Free-tier trade-offs, and how the design absorbs them:

- **The API sleeps after 15 idle minutes**, so the first request after a pause takes about a minute. On wake, the worker's startup sweep re-queues anything that was in flight. That's the same recovery path as a container restart.
- **Free Key Value is memory-only** and loses its data on restart. Harmless here: Redis only coordinates work, and the sweep rebuilds the queue from Postgres.
- **Free Postgres expires 30 days after creation.**
- **API and worker share one service** to stay within the free monthly instance hours. Locally, Compose runs them as separate containers.
- **Service names are global on Render.** If `lomi-api` is taken, Render adds a suffix; update the rewrite destination in `render.yaml` to match.
- **The deployed URL is public, and every upload spends Gemini credit.** Set a spending cap on the key in Google AI Studio.

### Developing without Docker for the apps

```sh
pnpm install
docker compose up -d postgres redis
set -a; . ./.env; set +a     # the Prisma CLI and seed read DATABASE_URL from the shell
pnpm turbo run build --filter @lomi/db
pnpm --filter @lomi/db db:deploy && pnpm --filter @lomi/db db:seed
pnpm dev                     # api :3000, worker, web :5173 (proxies /api)
```

The API and worker also read `.env` themselves in dev mode.

---

## Tests

```sh
pnpm check                   # turbo: lint + typecheck + unit tests, every package
pnpm test:integration        # needs Postgres: docker compose up -d postgres
```

No test calls the LLM. The worker tests use a fake model that answers from the real parsed fixture text, so they exercise PDF parsing, validation and carry-over for real. Each package's integration tests get their own database (`lomi_test_<package>`), because turbo runs them in parallel.

| Package | What is tested |
|---|---|
| `core` (25) | Evidence located across line breaks; paraphrase, case changes and made-up quotes rejected; value normalisation; a value must be stated in its own evidence; **invoice v1 → v2 flags exactly the two changed fields although every offset moved** |
| `worker` (11, Postgres) | Full extraction from the fixture PDF; **two racing runs produce one set of values and one LLM call**; a made-up quote becomes a gap; an LLM error leaves the version `failed` and retryable; malformed output keeps the raw response; a superseded version's result is discarded; **a dead worker's run is recovered by the sweep and completes**; **a Redis flush is recovered**; carry-over leaves exactly `due_date` and `total_amount` pending |
| `api` (22, Postgres) | Upload is 202 and **succeeds when Redis is down or hangs**; non-PDF, missing file and unknown type rejected; a new version supersedes one in flight; duplicate file is a 409; **concurrent uploads number versions 2 and 3, never collide**; review rules (approve, correct, gap fill, not on old or unextracted versions); progress counts; the re-extraction view |
| `db` (5, Postgres) | Seed is idempotent; one active run per version; one value per field per version; versions with history can't be deleted |
| `web` (13) | List order and statuses, retry, upload form; review grouping, previous value on changed fields, gap reasons, approve and correct requests, read-only old versions, failed banner; quote highlighting with overlaps |
| `contracts` (5) | Request validation; field specs match `fixtures/expected-fields.json` |

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of the above against a Postgres service container, and builds the Docker images.

---

## Monorepo layout

pnpm workspaces + Turborepo. `build`, `typecheck`, `lint`, `test` and `test:integration` go through [turbo.json](turbo.json): each package builds its dependencies first, and the Prisma client is generated before anything that imports it.

```
apps/
  api/          Fastify HTTP API: uploads, reads, reviews. Writes to Postgres, then enqueues.
  worker/       BullMQ consumer: claims a version, extracts, commits. Plus the recovery sweep.
  web/          Vite + React review UI (served by nginx in Docker, which proxies /api).
packages/
  core/         Pure domain logic: evidence check, normalisation, "unchanged?" decision. No I/O.
  extraction/   PDF → text (unpdf), prompt, Gemini client behind a small LlmClient interface.
  db/           Prisma schema, migrations, seed, client factory, integration-test helpers.
  contracts/    Types and zod schemas shared by API and UI; field specs per document type.
  config/       Shared tsconfig and ESLint config.
```

Why these boundaries:

- **The rules that decide what is trusted live in `core`, with no I/O.** Whether evidence is verbatim and whether a value is unchanged are the hallucination defence and the carry-over rule. They're plain functions, cheap to test thoroughly, and both the worker and (later) anything else can use them.
- **`extraction` is the only package that knows about the LLM provider.** Swapping Gemini for another model means implementing `LlmClient` (one method).
- **API and worker are separate processes.** A crashed or slow extraction never takes down uploads or reviews, and they scale independently. They share no state except Postgres and the queue name.
- **`contracts` holds the HTTP shapes once.** The UI imports types only, so no validation library ships to the browser.

---

## Data model

```
documents 1─* document_versions 1─1 version_files (PDF bytes)
                     │
                     ├─* extraction_runs      one per attempt: model, prompt, raw response, error, lease
                     │
                     └─* extracted_values     UNIQUE (version_id, field)
                              │   └─ previous_value_id ──▶ same field in the previous extracted version
                              └─* reviews     append-only; carried_from_review_id ──▶ the review it was copied from
```

- **A version is the unit of extraction.** Its status is `queued → extracting → extracted | failed`, with `failed → queued` on retry and `superseded` for a version replaced while still in flight. The API's `status` is the current version's.
- **Each version keeps its own parsed text.** Evidence for version N is validated and highlighted against N's text, even after N+1 exists.
- **`extracted_values` holds one row per expected field**, including gaps (`value = null`, `gap_reason` set). Evidence is stored as the exact substring of the parsed text plus its offsets, along with a whitespace-normalised `evidence_key` for comparing versions.
- **Reviews are append-only, and a correction sits beside the value.** The extracted value is never overwritten. The effective value is the latest review's correction, otherwise the extracted value. `review_state` on the value is a denormalised copy of the latest review, so list and progress queries don't scan reviews.
- **Nothing is deleted.** Every foreign key is `ON DELETE RESTRICT`, so old versions, runs, values and reviews stay queryable.
- **PDFs are stored in Postgres** (`version_files`, kept apart so normal queries never load them). Postgres is then the only durable store: no volume shared between API and worker, and nothing a Redis flush can lose. At scale this moves to object storage (see below).

Constraints that carry correctness, not just validation:

| Constraint | Guarantees |
|---|---|
| `UNIQUE (version_id, field)` on values | Extracting a version twice can't duplicate values |
| Partial unique index: one `queued`/`running` run per version (hand-written in the migration; Prisma can't express it) | Two workers can't both be extracting the same version |
| `UNIQUE (document_id, version)`, plus a row lock on the document when adding a version | Concurrent uploads get distinct, gap-free version numbers |

---

## How extraction is coordinated

**Redis only carries work. Postgres is the source of truth** for every status, value, review and run outcome. If Redis lost everything, Postgres alone says what still needs doing.

```mermaid
sequenceDiagram
    participant UI
    participant API
    participant PG as Postgres
    participant R as Redis (BullMQ)
    participant W as Worker
    participant LLM as Gemini

    UI->>API: POST /documents (PDF)
    API->>PG: insert version (queued) + file, commit
    API-->>R: add job, jobId = versionId (best effort, ≤1s)
    API->>UI: 202 Accepted
    R->>W: job
    W->>PG: claim: lock version, create run (running, 30s lease), version → extracting
    W->>PG: store parsed text and prompt
    W->>LLM: prompt + JSON schema
    LLM->>W: candidates
    W->>W: validate evidence (core)
    W->>PG: one transaction: values + carried reviews, run succeeded, version extracted
```

What happens when something fails:

| Failure | Outcome |
|---|---|
| Redis down or slow during upload | Upload still returns 202 (the enqueue is capped at 1s). The version is `queued` in Postgres; the sweep enqueues it. |
| Worker killed or container restarted mid-extraction | The run stops heartbeating (every 10s). Once its 30s lease lapses, the sweep (every 15s) marks the run `abandoned` and the version `queued`, and it's extracted again. Worst case about 45s. |
| `FLUSHALL` + restart | Every queued job is gone from Redis but not from Postgres. The worker's startup sweep re-enqueues every `queued` version. Expired runs are recovered as above. No value or review lived in Redis. |
| Same version enqueued twice (retry, sweep, impatient user) | `jobId = versionId` makes the second add a no-op. If two jobs still race, the claim locks the version row; the loser sees a live lease and skips. The unique constraints are the backstop. |
| LLM error, malformed output, unreadable PDF | The run and version become `failed` with the error message, which the UI shows with a **Retry** button. A failure is a state, not an exception. |
| Worker loses contact but keeps running, then tries to commit | The commit re-checks, under a row lock, that its run is still `running` and the version still `extracting`. If not, the result is discarded. |
| Postgres down | Nothing is accepted (uploads return 500) and nothing is lost. A worker mid-run can't commit; its lease lapses and the version is retried once Postgres is back. |

Every run stores its prompt before calling the model, plus the raw response (or the error) after, in `extraction_runs`.

### The hallucination defence

The model returns, per field, a value, a quote and, if nothing was found, a reason. `core.validateExtraction` then:

1. **Finds the quote verbatim in this version's parsed text**, tolerating only whitespace differences (quotes often span line breaks). If it isn't there, the field becomes a gap: *"quoted evidence does not appear verbatim in this version"*.
2. **Normalises the value by type:** dates to `YYYY-MM-DD`, money to `5230.29`, percent to `4.2`.
3. **Checks the value is stated in its own evidence.** For example, the right line quoted with a wrong total is a gap.
4. **Stores the evidence as it appears in the document**, not as the model typed it, with its offsets.

A field the model didn't return, or returned without a value, is a gap with the model's reason.

### What "unchanged" means (review carry-over)

A value in version N+1 keeps its review from N when the **normalised value is equal** and **the evidence is the same**: either the two quotes are identical after normalising whitespace, or **N's quote still appears verbatim in N+1's text**.

Position is ignored on purpose. The revised invoice adds a heading and a paragraph, which moves every offset, but `Invoice Number: INV-2025-0847` is still there word for word. The second condition absorbs the model quoting the same line slightly differently from one run to the next.

- A value that is carried over gets a copy of the previous review (`carried_from_review_id` points at the original) and is marked **carried over**.
- Anything else is **pending**, linked to the previous value so the UI can show what it was and how it was reviewed.
- Only reviewed values carry over. A pending value stays pending.
- Two gaps count as unchanged.

The baseline is the latest earlier version that finished extracting.

---

## Decisions the brief left open

| Decision | Choice | Why |
|---|---|---|
| A correction replaces the value, or sits beside it? | **Beside it.** Reviews are append-only; the extracted value is kept. | Keeps provenance (what the model said vs what the reviewer decided) and the full history. The API and UI show the effective value, with the extracted one struck through. |
| A new version arrives while the previous one is extracting | **Supersede.** The older version becomes `superseded` and its run `abandoned`; its result is discarded if it finishes. | A version still extracting has no reviews, so nothing is lost. Queuing would spend an LLM call on a document nobody will review; rejecting would push the problem onto the client. |
| Store parsed text, or re-parse? | **Store it per version.** | Evidence offsets must stay valid against exactly the text they were computed on. Parsing is also not guaranteed to be stable across library upgrades. |
| Which versions can be reviewed? | **Only the current, extracted version.** Older versions are read-only (409). | A review on N after N+1 exists would never reach N+1. Reviews take a shared lock on the document, so one can't land on a version that a concurrent upload just superseded. |
| Same file uploaded again as a new version | **409 `DUPLICATE_VERSION`**, by sha256. | Stops a double-click from creating a version and an LLM call. |
| How the UI stays current | **Poll every 2s, only while something is queued or extracting**; otherwise refresh on window focus. | Status changes a few times per document, seconds apart. Polling only while active is simpler than SSE or WebSockets (no connection state, works through any proxy) and costs nothing when idle. |
| PDFs | In Postgres | One durable store for a take-home with 2 KB files; see the 10k section. |
| LLM | Gemini (`gemini-3.5-flash`) with a JSON response schema | Schema-constrained output. Temperature left at the default: consistency comes from validation, not sampling. The model is set with `GEMINI_MODEL`. |

---

## API

| Method & path | Notes |
|---|---|
| `GET /documents` | List with current version, status, last error, progress |
| `POST /documents` | Multipart `type` (`invoice` \| `lease` \| `market_report`), `file`, optional `title`. **202.** PDF checked by magic bytes, ≤10 MB |
| `POST /documents/:id/versions` | Multipart `file`. **202**, includes which versions it superseded. 409 if identical to the latest |
| `POST /documents/:id/retry` | Re-queue a failed current version. 409 otherwise |
| `GET /documents/:id[?version=N]` | Version, parsed text, values with evidence, effective value, review history, previous value and review; all versions |
| `GET /documents/:id/progress` | `{ total, pending, approved, corrected, carriedOver }`. Disjoint: a value counts as carried over until reviewed again |
| `GET /documents/:id/file[?version=N]` | The original PDF |
| `POST /values/:id/review` | `{"action":"approve","note?"}` or `{"action":"correct","value","note?"}` |

Errors are always `{ "error": { "code", "message" } }`.

---

## Known limitations

- **Evidence is often a whole sentence.** The prompt asks for the full line or sentence containing the value. When two fields quote the same sentence (lease start and term), an edit anywhere in it sends both back for review. That errs on the safe side.
- **The "stated in its evidence" check has a blind spot.** It catches a value absent from its quote. It can't tell 4.2 from 4.9 when both are in the quoted sentence ("declined to 4.2%, down from 4.9%"); there the model's choice and the human review are the defence.
- **The first occurrence of a quote is used** for its offsets. A label-less quote that appears twice would highlight the first one.
- **Text-only PDFs.** A scanned PDF fails with "no extractable text"; there's no OCR.
- **Recovery waits for the lease.** After a crash, extraction resumes within about 45 seconds, not instantly.

## Cut for time, and what I'd do next

- **Automatic retry with backoff** for transient LLM errors (429/503). Today every failure needs a manual Retry. I'd retry transient errors in the worker and keep permanent ones manual.
- **Auth and users.** Reviews aren't attributed to anyone.
- **A PDF view with highlights.** The UI highlights the parsed text, which is exact but not the original layout.
- **Slim production images.** The Node image (1.3 GB) contains the whole workspace with dev dependencies; `turbo prune` and a production install would shrink it a lot.
- **Cost and quality tracking:** token counts per run, prompt versions, and a small evaluation set over the fixtures to catch prompt regressions.
- **Browser end-to-end tests** (Playwright) over the upload → review → re-upload flow.
- **Abuse protection for the public deployment:** authentication or a per-day upload cap. Today only the provider-side spending cap limits cost.

## At 10,000 documents

- **Files to object storage** (S3/GCS), with Postgres keeping the key and sha256. Upload directly with signed URLs, so files don't pass through the API.
- **The sweep must stop scanning everything.** Enqueue only versions that have sat `queued` longer than a threshold, in batches, and run it on one worker (an advisory lock) instead of all of them.
- **Worker throughput follows LLM rate limits,** not CPU. Use BullMQ's rate limiter per provider quota, autoscale workers on queue depth, and consider the provider's batch API for backfills (cheaper, slower).
- **List endpoints need pagination and filters** (status, type, "needs review"). Progress counts come from a `GROUP BY` today; keep counters on the version, updated in the same transaction as reviews.
- **Large documents** need chunked extraction, with evidence still validated against the full text. Parsed text in Postgres is fine (TOAST compresses it), but it should stay out of list queries.
- **Observability:** per-run latency, failure rate by error type, gap rate per field (a drifting gap rate signals a prompt or document-format problem), and LLM cost per document.
- **Review queues** across documents ("everything pending, oldest first") rather than document by document.
