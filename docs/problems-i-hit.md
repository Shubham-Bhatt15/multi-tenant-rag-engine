# Problems I Hit (and how I fixed them)

A log of real bugs and design problems from building the Multi-Tenant Permission-Aware Knowledge Engine. Each entry has the **symptom**, **root cause**, **how I diagnosed it**, the **fix**, and the **lesson**.

---

## Phase 1, Day 1: Infrastructure

### 1. Native Windows Postgres hijacked my connection on port 5432

- **Symptom:** `npm run migrate up` failed with `database "knowledge" does not exist`, even though the Docker container had that database.
- **Root cause:** A native PostgreSQL Windows service was already listening on port 5432. My Node app connected to that server instead of the Docker container. The connection succeeded, so there was no warning, but it went to the wrong database server.
- **Diagnosis:** `Get-NetTCPConnection -LocalPort 5432` followed by `Get-Process -Id <pid>` showed a `postgres` process that was not Docker.
- **Fix:** Mapped the container to a different host port (`5433:5432`) and updated both URLs in `.env`.
- **Lesson:** "Connected successfully" does not mean "connected to the right thing." Check what owns a port before debugging the app. Using a non-default port also prevents migrations and the app from silently targeting different databases.

### 2. Bash commands don't work in Windows PowerShell

- **Symptom:** `mkdir -p src/{config,db}`, `touch`, `cp`, `&&`, and `curl` behaved differently or failed.
- **Root cause:** PowerShell has no brace expansion. `&&` only works in PowerShell 7+. `curl` is an alias for `Invoke-WebRequest` in PowerShell 5.1.
- **Fix:** Used `New-Item -ItemType Directory`, `;` instead of `&&`, `Copy-Item`, and `curl.exe` or `Invoke-RestMethod`.
- **Lesson:** Translate shell commands for the actual environment. Write setup docs for the OS the reader uses.

### 3. Docker Compose rejected `.env` because of a stray `@"` line

- **Symptom:** `docker compose exec ...` failed with `unexpected character "@" in variable name`.
- **Root cause:** When I created `.env` with a PowerShell here-string, the opening `@"` was saved as line 1 of the file. Node's `--env-file` silently skips lines it can't parse, so the app kept working. Docker Compose auto-loads `.env` from the current directory and is strict, so it refused to run.
- **Diagnosis:** The error message quoted the exact line, and `Get-Content .env` confirmed it.
- **Fix:** Deleted the stray line and ran Docker commands from the project root.
- **Lesson:** Different tools parse the same file with different strictness. Lenient parsers hide mistakes until a strict tool finds them.

---

## Phase 1, Day 2: Auth and RBAC

### 4. `jwt.sign` failed to compile under `exactOptionalPropertyTypes`

- **Symptom:** "No overload matches this call" on `jwt.sign(..., { expiresIn })`.
- **Root cause:** My `tsconfig.json` had `exactOptionalPropertyTypes: true`. `SignOptions["expiresIn"]` includes `undefined`, and the strict flag refuses to assign `undefined` to an optional property that doesn't explicitly allow it. The other overload errors in the message were TypeScript listing every overload it tried.
- **Fix:** `type ExpiresIn = NonNullable<SignOptions["expiresIn"]>` and cast `env.JWT_EXPIRES_IN as ExpiresIn`. I had defined `ExpiresIn` but kept using the old cast, so I had to change the call too.
- **Lesson:** Read the specific overload that matches your intent. Strict flags are worth keeping, but they need targeted type fixes.

### 5. Editor showed `SignOptions = unresolved any`

- **Root cause:** A stale TypeScript language server, not a code problem. `@types/jsonwebtoken` was installed.
- **Fix:** `npm ls @types/jsonwebtoken` to confirm, then "TypeScript: Restart TS Server".
- **Lesson:** Trust `npx tsc --noEmit` over editor hover text. The compiler is the source of truth.

### 6. Malformed JSON returned 500 instead of 400

- **Symptom:** A broken request body returned `{"error":"INTERNAL"}`.
- **Root cause:** `express.json()` throws an error with `type: "entity.parse.failed"`. My error handler only knew `ZodError` and `HttpError`, so everything else became a 500.
- **Fix:** Added a branch that maps `entity.parse.failed` to 400 `BAD_JSON`, and a regression test.
- **Lesson:** Client mistakes must be 4xx. A 500 means "the server is broken", which pollutes monitoring and alerts. Test your error handler with deliberately bad input.

### 7. `curl.exe` mangled JSON quoting in PowerShell 5.1

- **Symptom:** `curl: (3) URL rejected: Found a backslash`, plus a 500 from the server.
- **Root cause:** PowerShell 5.1 mangles `\"` when passing arguments to native programs, so curl received broken JSON. The 500 was problem 6, exposed by the broken body.
- **Fix:** Used `Invoke-RestMethod` with a body stored in a variable, and printed `$_.Exception.Response.StatusCode.value__` in a catch block.
- **Lesson:** When a request fails strangely, change the client to separate client bugs from server bugs. One symptom can hide two bugs.

### 8. Vitest workers didn't see `.env` values

- **Symptom:** `ZodError: APP_DATABASE_URL, REDIS_URL, JWT_SECRET received undefined` at import time of `env.ts`.
- **Root cause:** `node --env-file` loads variables into the parent process, but Vitest runs tests in worker processes that don't reliably inherit them. The error said `undefined`, not a bad value, which pointed to loading and not a wrong string.
- **Fix:** `vitest.config.ts` using `loadEnv(mode, process.cwd(), "")` to inject all variables into `test.env`, and the script `"test": "vitest run"`.
- **Lesson:** Each runtime (dev server, test runner, Docker) loads configuration differently. `undefined` means "not loaded"; a wrong value gives a different error.

### 9. Stale roles inside JWTs (a design trade-off, not a bug)

- **Observation:** After I changed a user's role to `viewer` in the database, their old token still worked as `admin` until it expired.
- **Root cause:** JWTs are stateless, so the role is baked into the token at login.
- **Options:** Short expiry, a `token_version` column checked on each request, or re-checking the role in the database on sensitive routes. Refresh tokens would help with the short-expiry option.
- **Decision for now:** 1-hour expiry. Revisit before production.
- **Lesson:** Stateless auth trades revocability for scalability. Know which side you chose.

---

## Phase 1, Day 3: Documents and tenant isolation

### 10. Docker Desktop had stopped, and the tests looked like application bugs

- **Symptom:** `ECONNREFUSED ::1:5433`, 500s from register and login, and 14 document tests shown as "skipped".
- **Root cause:** Docker Desktop wasn't running, so Postgres was unreachable. The three tests that passed (no token, bad JSON, viewer 403) never touch the database, which was the clue. The documents tests were "skipped" because `beforeAll` crashed on its first DB call.
- **Fix:** Started Docker Desktop, waited for "Engine running", and ran `docker compose up -d`. Data survived because it lives in a named volume.
- **Lesson:** When many DB-backed tests suddenly fail with 500s, check infrastructure first (`docker compose ps`) before reading application code.

### 11. Migration recorded as applied, but it did nothing

- **Symptom:** `\d documents` showed no `storage_path` column, and inserts failed with `column "storage_path" does not exist`. Yet `pgmigrations` listed migrations 003 and 005 as applied, and `npm run migrate up` said "No migrations to run!"
- **Root cause:** The `-- Up Migration` and `-- Down Migration` marker comments had been lost when the files were saved. node-pg-migrate uses those comments to find the SQL sections. With no recognised up-section it ran nothing and still recorded the migration. Migration 004 had its markers, which is why its policy change took effect and 003's column did not.
- **Diagnosis:** Compared `pgmigrations` against the real schema with `\d documents`, and compared file sizes in `dir server\migrations` against expectations.
- **Fix:** Restored the markers (with the space: `-- Up Migration`), made the SQL idempotent with `IF NOT EXISTS`, and added the column directly once with `psql` because the tracker would never re-run an applied migration. Then rebuilt from scratch with `docker compose down -v`, `up`, and `migrate up` to prove a fresh clone works.
- **Lesson:** A migration tracker records that a file was processed, not that the schema changed. After each migration, verify the schema directly. Test migrations from an empty database. Idempotent SQL makes repairs safe.

### 12. RLS setting returns an empty string, not NULL, after a transaction

- **Problem:** The original policy was `org_id = current_setting('app.org_id', true)::uuid`. After a transaction-local `set_config(..., true)` ends, a reused pooled connection returns `''` for that setting, not NULL. `''::uuid` throws `invalid input syntax for type uuid` instead of returning zero rows.
- **Fix:** Migration 004 rewrote every policy as `org_id = NULLIF(current_setting('app.org_id', true), '')::uuid`. An empty value becomes NULL, which matches nothing, so the policy fails closed.
- **Lesson:** Security controls should fail closed and fail cleanly. Test the "no context" path explicitly.

### 13. Design decision: the audit log shares the business transaction

- **Choice:** `auditLog(c, entry)` takes the caller's transaction client and does not open its own connection.
- **Why:** With a separate connection, a crash between the two writes could leave a document with no audit row, or an audit row for a change that rolled back. One transaction means both happen or neither does.
- **Related:** The audit log is append-only at two layers: `REVOKE UPDATE, DELETE, TRUNCATE` from `app_user`, plus triggers that raise exceptions. The test for "cannot be modified" gets `permission denied` because the privilege check fires before the trigger.

### 14. Design decision: 404, not 403, for documents a user may not see

- **Why:** A 403 confirms that a restricted document exists. For hidden resources, "not found" leaks nothing. The same rule applies across tenants.
- **Also:** `org_id` always comes from the JWT, never the request body, and uploaded files are stored under a generated UUID name so a user-supplied filename can't cause path traversal.

### 15. A security test that passed for the wrong reason

- **Symptom:** With RLS deliberately disabled to test my tests, three tests failed instead of the two I predicted.
- **Root cause:** My "tenant B cannot insert a row for tenant A" test used `uploaded_by = gen_random_uuid()`, a user that doesn't exist. With RLS on, the policy rejected the row before the foreign key was checked, so the test passed. With RLS off, the foreign key failed first. The test was passing, but it never proved that RLS was what stopped the insert.
- **Fix:** Used a real user from org B as `uploaded_by`, so only RLS can block the insert. Verified by disabling RLS again and watching it fail for the intended reason.
- **Lesson:** A security test you've never seen fail proves nothing. For each test, remove the control and confirm it fails for the intended reason, not for an incidental one.

### 16. Experiment hygiene: restore what you disable

- **What happened:** After the RLS-off experiment I re-ran the tests and still saw three failures. RLS was still disabled, and the improved insert test had succeeded and left a junk row (`title = 'x'`), which also affected the "no tenant context returns nothing" check.
- **Fix:** Re-enabled RLS with `ENABLE` and `FORCE`, verified with `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname='documents'` (expect `t | t`), deleted the leftover row, and re-ran the suite (20 passing).
- **Lesson:** Tests that mutate shared state should clean up, or use unique data. When you disable a safety control for an experiment, restore it immediately and verify.

---


### 17. Single quotes broke the rate limiter key
- **Symptom:** none visible; every client shared one counter.
- **Root cause:** `'rl:${...}'` is a literal string, not a template.
- **Fix:** backticks. A "counts each key separately" test catches it.
- **Lesson:** valid code can be wrong, so test behavior.

### 18. Rate limiter failed open and hid a Redis outage
- **Symptom:** 4th request returned 200; `Command timed out` in logs.
- **Root cause:** Docker Desktop stopped; limiter intentionally fails open.
- **Lesson:** fail-open protects availability but masks failures. Check infrastructure first.

### 19. `(m: "x")` vs `(m = "x")`
- **Root cause:** colon is a type (literal type, required); equals is a default.
- **Lesson:** the error appeared in the caller, not the definition. Follow relatedInformation.

### 20. Missing import broke every test suite
- **Root cause:** `env` used but not imported in `documents.routes.ts`; `app.ts` loads it, so all suites failed.
- **Lesson:** read the first failure, not the total.

### 21. 200 with an empty body
- **Root cause:** `listAuditLogs` forgot to `return`; `res.json(undefined)` still sends 200.
- **Lesson:** assert on the body; declare return types.

### 22. Idempotency middleware not wired into the route
- **Symptom:** same key, two different document ids.
- **Lesson:** behavior tests catch what the compiler cannot.

### 23. Save the response before sending it
- **Design:** persisting in `res.on("finish")` lets a fast retry see `in_progress`.
- **Fix:** wrap `res.json`, persist, then send.

### 24. Test uploads flooded git
- **Symptom:** 361 changed files.
- **Root cause:** every test run writes real files to `server/storage`; some were committed on Day 3.
- **Fix:** ignore the folder, `git rm -r --cached`, and use a separate test storage dir.

Benchmarked 429s: the first run measured 33k error responses, because tsx watch doesn't reload .env. Always check the non-2xx count.
Module resolution: a script in eval/ couldn't import a package installed in server/, so eval/ got its own package.json.

Swallowed errors show up as timeouts. Read stderr before the assertion. A missing quote and a missing return in a handler caused the failures, and the type system can't see SQL strings

BullMQ silently ignores a duplicate jobId, so a retry did nothing until requeueDocument removed the old job first.
The Day 7 DLQ guard dropped second failures, fixed with AND retried_at IS NULL.
documents.last_error doesn't exist; the column is error. SQL strings are invisible to TypeScript, so check \d first.
The fake embedder had {text} instead of ${text}. Your embedder test failed without the $ and passed with it.
The client-side poller measured 35-60 s; DB timestamps showed about 11.5 s.
The retry endpoint needs both the FOR UPDATE lock and the retried_at check. Ten concurrent requests plus a 150 ms sleep gave ten 202s without them.
The Day 7 failure tests stayed green with a broken column, so they were weak for the non-final branch.

A hybrid search test expected 50 vector-ranked hits and started getting 45. Five results came only from full-text search. I fixed the assertion. Why it passed earlier is not confirmed.