# Starter Edge App Template

Minimal portable **Edge 1.0 + SQLite** application ready to publish to Takosumi Store with zero idle compute cost.

## Layout

- `src/worker.mjs` — Pure Web-Standard ES module Worker using Edge `SQLiteDatabase/1.0.0` (`env.DB.query` / `env.DB.execute`).
- `migrations/0001_init.sql` — Initial SQLite schema applied atomically via `SQLiteMigrationApplication/1.0.0`.
- `deploy/takoform-edge-v1/` — OpenTofu deployment module calling `takos-inc/takoform-edge-modules//modules/edge-sqlite-app?ref=v0.1.0`.
- `.well-known/takosumi.json` — Takosumi `takosumi.com/v2.6` Repository install manifest.
- `.well-known/tcs.json` — Takosumi Store catalog metadata (`tcs.repo/v1`).
- `scripts/build-and-pin.mjs` — Zero-dependency helper implementing the 3-commit immutable SHA pinning workflow.

## Package and Pin

```sh
# 1. Stage Worker and SQL migration files
node scripts/build-and-pin.mjs stage --worker src/worker.mjs --migrations migrations
git add deploy/takoform-edge-v1/artifacts
git commit -m "build: stage edge artifacts"

# 2. Write immutable JSON manifests pinned to Commit 1
node scripts/build-and-pin.mjs manifests --repo OWNER/REPO --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/artifacts/*-manifest.json
git commit -m "build: pin edge manifests"

# 3. Pin Commit 2's manifest URLs and SHA-256 digests in variables.tf
node scripts/build-and-pin.mjs pin --repo OWNER/REPO --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/variables.tf
git commit -m "release: pin v0.1.0 defaults"

# 4. Validate and tag
(cd deploy/takoform-edge-v1 && tofu init -backend=false && tofu validate)
git tag -a v0.1.0 -m "v0.1.0"
git push origin main v0.1.0
```

See [`docs/publish-in-5-minutes.md`](../../docs/publish-in-5-minutes.md) for the complete publishing guide.
