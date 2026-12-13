# Publish Your App to Takosumi Store in 5 Minutes

This guide walks through packaging any static web app or portable Edge 1.0 Worker so anyone can install it into their own Takosumi Workspace with a single click—using immutable content-addressed artifacts, zero lock-in, and zero idle compute cost.

## Prerequisites

- **OpenTofu `>= 1.11.0`** (`tofu version`)
- **Node.js `>= 20`** or **Bun `>= 1.2`** (for the zero-dependency pin script)
- A public Git repository on GitHub (MIT / Apache-2.0 / BSD or compatible license for Store distribution)

## Step 1: Pick the Right Module (30 seconds)

Create `deploy/takoform-edge-v1/` in your repository and select one of the three modules from `takos-inc/takoform-edge-modules`:

| App Type | Module | What You Build |
| --- | --- | --- |
| Static SPA / HTML+CSS+JS (no backend) | `edge-static-app` | Static `dist/` directory (`<= 512` files). Runs with `handlers = []` (0 Worker scripts). |
| API / Proxy / Stateless Worker (+ optional UI, KV, Bucket) | `edge-worker-app` | Single bundled ES module `index.mjs` (+ optional static `dist/`). |
| Full-stack app with persistent relational data | `edge-sqlite-app` | Bundled ES module `index.mjs` + ordered SQL files `migrations/0001_*.sql` (+ optional static `dist/`). |

Copy the starter skeleton from [`templates/starter-edge-app`](../templates/starter-edge-app) or drop in `deploy/takoform-edge-v1/main.tf`, `variables.tf`, and `outputs.tf` calling your chosen module pinned to `?ref=v0.1.0`.

> **Portable Worker API rule:** Workers must use standard Web APIs (`fetch`, `Request`, `Response`, `crypto.subtle`) and Edge Forms 1.0.0 bindings (`env.DB.query` / `env.DB.execute` / `env.DB.transaction`, `env.KV.get` / `put`, `env.BUCKET.get` / `put`). Do not import vendor-specific runtime modules.

## Step 2: Build and Pin Artifacts in 3 Immutable Commits (2 minutes)

Takoform v1 Hosts verify every artifact by fetching a direct HTTP 200 JSON manifest (zero redirects, `identity` encoding) whose exact bytes match `sha256`. Because a Git commit hash depends on the files inside it, immutable pinning uses **3 small commits**:

1. **Commit 1 — Stage raw payload files** (built Worker, static assets, SQL migrations):

   ```sh
   # Static-only app:
   node scripts/build-and-pin.mjs stage --assets dist

   # Worker + SQLite app:
   node scripts/build-and-pin.mjs stage --worker dist/worker.mjs --assets dist/client --migrations migrations

   git add deploy/takoform-edge-v1/artifacts
   git commit -m "build: stage edge artifacts"
   ```

2. **Commit 2 — Generate immutable JSON manifests referencing Commit 1's SHA**:

   ```sh
   PAYLOAD_SHA="$(git rev-parse HEAD)"
   node scripts/build-and-pin.mjs manifests --repo OWNER/REPO --sha "$PAYLOAD_SHA"

   git add deploy/takoform-edge-v1/artifacts/*-manifest.json
   git commit -m "build: pin edge manifests"
   ```

   Every file entry in `worker-manifest.json`, `assets-manifest.json`, and `schema-manifest.json` now points to `https://raw.githubusercontent.com/OWNER/REPO/<PAYLOAD_SHA>/...` with its verified SHA-256 digest.

3. **Commit 3 — Pin Commit 2's manifest URLs and digests in `variables.tf`**:

   ```sh
   MANIFEST_SHA="$(git rev-parse HEAD)"
   node scripts/build-and-pin.mjs pin --repo OWNER/REPO --sha "$MANIFEST_SHA"

   git add deploy/takoform-edge-v1/variables.tf
   git commit -m "release: pin manifest defaults"
   ```

Why 3 commits? Every URL in `variables.tf` resolves to an immutable Git commit SHA on `raw.githubusercontent.com` (direct HTTP 200, zero redirects), and every byte from `variables.tf` down to individual JS/SQL/HTML files is cryptographically anchored by SHA-256.

## Step 3: Declare `.well-known/takosumi.json` and `.well-known/tcs.json` (1 minute)

Takosumi reads two JSON files at the root of your repository:

### `.well-known/takosumi.json` (Install Contract)

Declares which OpenTofu module to install (`deploy/takoform-edge-v1`), how Workspace inputs map to OpenTofu variables, and which output provides the launcher URL (`launch_url`):

```json
{
  "apiVersion": "takosumi.com/v2.6",
  "kind": "Repository",
  "install": {
    "modules": {
      "deploy/takoform-edge-v1": {
        "inputs": [
          {
            "name": "project_name",
            "source": { "kind": "capsule_name" },
            "role": "service_name",
            "type": "string",
            "format": "subdomain",
            "label": { "en": "App name", "ja": "アプリ名" },
            "advanced": true
          },
          {
            "name": "assets_manifest_url",
            "source": { "kind": "module_default" },
            "type": "string",
            "format": "url",
            "label": { "en": "Static assets manifest URL", "ja": "静的アセットマニフェストURL" },
            "advanced": true
          },
          {
            "name": "assets_manifest_sha256",
            "source": { "kind": "module_default" },
            "type": "string",
            "label": { "en": "Static assets manifest SHA-256", "ja": "静的アセットマニフェストSHA-256" },
            "advanced": true
          }
        ],
        "interfaces": [
          {
            "key": "launcher",
            "name": "my-app.launcher",
            "spec": {
              "type": "interface.ui.surface",
              "version": "1",
              "document": {
                "launcher": true,
                "display": { "title": "My App" }
              },
              "inputs": {
                "url": {
                  "source": "output",
                  "outputName": "launch_url",
                  "outputType": "url"
                }
              },
              "access": { "visibility": "workspace" }
            },
            "bindingRequests": [
              {
                "key": "installer",
                "subject": { "source": "installing_principal" },
                "permissions": ["ui.open"],
                "delivery": { "type": "none" }
              }
            ]
          }
        ]
      }
    }
  }
}
```

For `edge-worker-app` or `edge-sqlite-app`, add the corresponding `module_default` inputs (`worker_manifest_url`, `worker_manifest_sha256`, `schema_manifest_url`, `schema_manifest_sha256`) and any user-facing `source: { "kind": "user" }` inputs (marking secret inputs with `"secret": true`).

### `.well-known/tcs.json` (Store Listing Metadata)

```json
{
  "schemaVersion": "tcs.repo/v1",
  "id": "my-app",
  "modulePath": "deploy/takoform-edge-v1",
  "kind": "worker",
  "surface": "service",
  "provider": "edge",
  "category": "productivity",
  "tags": ["productivity", "edge"],
  "suggestedName": "my-app",
  "name": { "en": "My App", "ja": "My App" },
  "description": {
    "en": "Short description of what the app does.",
    "ja": "アプリの簡潔な説明。"
  },
  "badge": { "en": "Edge", "ja": "Edge完結" },
  "iconUrl": "public/icon-512.png"
}
```

Ensure `iconUrl` points to a real committed PNG/SVG asset in your repository.

## Step 4: Validate Locally with OpenTofu (30 seconds)

Verify formatting, provider resolution, and HCL types before tagging:

```sh
cd deploy/takoform-edge-v1
tofu fmt -check
tofu init -backend=false
tofu validate
```

Optional live smoke test against any Takoform v1 Host:

```sh
export TAKOFORM_ENDPOINT="https://api.takoserver.com"
export TAKOFORM_TOKEN="<bearer-token>"
export TAKOFORM_ALLOWANCE_ID="<allowance-id>"

tofu plan
tofu apply
curl -fsS "$(tofu output -raw launch_url)"
tofu destroy
```

## Step 5: Tag a SemVer Release and Publish (30 seconds)

```sh
git add .well-known
git commit -m "chore: add Takosumi install and Store manifests"
git tag -a v0.1.0 -m "v0.1.0"
git push origin main v0.1.0
```

Your repository can now be installed directly into any Takosumi Workspace by repository URL (`https://github.com/OWNER/REPO` at tag `v0.1.0`), or submitted to the public Takosumi Store catalog.

## Checklist Before Tagging

- [ ] `StaticAssetBundle` contains `<= 512` files (for static or hybrid apps).
- [ ] Every manifest URL in `variables.tf` uses a 40-character lowercase Git commit SHA on `raw.githubusercontent.com` (never `main` or a mutable branch/tag).
- [ ] Every `*_sha256` matches `sha256sum deploy/takoform-edge-v1/artifacts/*-manifest.json` exactly.
- [ ] `outputs.tf` exposes `launch_url`, `app_url`, `worker_name`, and `edge_resource_ids`.
- [ ] Secrets are never hardcoded in `vars` or `variables.tf`; pass them via `ephemeral = true` variables into `private_inputs_wo`.
- [ ] `tofu init -backend=false && tofu validate` exits `0`.
