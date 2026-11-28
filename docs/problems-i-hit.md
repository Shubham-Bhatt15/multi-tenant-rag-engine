Port conflict: native Windows Postgres on 5432 silently intercepted my connection, so migrations failed with "database does not exist". Diagnosed with Get-NetTCPConnection -LocalPort 5432, fixed by mapping Docker to 5433.

SignOptions["expiresIn"] fail to compile. Fixed with NonNullable<>.
Stale JWT roles: the role lives inside the token, so role changes need a re-login. Options: short expiry, token version, or a DB re-check on sensitive routes.
Malformed JSON returned 500: the error handler didn't recognize body-parser errors. Added an entity.parse.failed branch that returns 400.
PowerShell quoting: curl.exe mangled \" in JSON bodies. Switched to Invoke-RestMethod.
Vitest env: workers don't inherit node --env-file. Fixed by loading .env through loadEnv in vitest.config.ts.