# End-to-End Developer Guide: Pure-Edge SQLite + MCP App

Build, test locally, verify in CI, publish to Takosumi Store, and invoke a Pure-Edge SQLite + Streamable-HTTP MCP (`2025-11-25`) application from `takos`.

Every command, flag, import path, and endpoint in this guide is verified against:

- [`takos-inc/takoform-edge-modules@v0.2.0`](https://github.com/takos-inc/takoform-edge-modules) (`create-takosumi-app`, `verify-edge-app`, `edge-sqlite-app`)
- [`@takos-inc/edge-kit@v0.1.0`](https://github.com/takos-inc/edge-kit) (Pure Web Standard SQLite, Interface OAuth, RFC 9728, and MCP `2025-11-25` SDK)
- [`takos-inc/takosumi-dev-server`](https://github.com/takos-inc/takosumi-dev-server) (loopback OIDC + Interface OAuth `taksrv_dev_*` simulator and `mcp:smoke`)
- [`takos-inc/takosumi-store`](https://github.com/takos-inc/takosumi-store) (TCS 2.0 catalog) and [`takos-inc/takos`](https://github.com/takos-inc/takos) (workspace MCP client)

## Prerequisites

- **Node.js `>= 22`** and **Bun `>= 1.4.0`** (`1.4.2` recommended; `edge-kit`'s `bun.lock` uses `lockfileVersion: 2`)
- **OpenTofu `>= 1.11.0`** (`tofu version`)
- **`git`**, **`curl`**, and **`jq`**
- A public GitHub repository for immutable artifact pinning and Store submission

## Workflow Overview

| Step | Goal | Primary Tool |
| --- | --- | --- |
| 1 | Scaffold SQLite + MCP app & wire `@takos-inc/edge-kit@v0.1.0` | `create-takosumi-app --template sqlite-mcp` |
| 2 | Test Interface OAuth (`taksrv_dev_*`) and MCP `2025-11-25` locally | `takosumi-dev-server` + `bun run mcp:smoke` |
| 3 | Pin artifacts in 3 immutable commits & automate CI verification | `build-and-pin.mjs` + `verify-edge-app@v0.2.0` |
| 4 | Publish listing to Takosumi Store & verify TCS 2.0 readback | `store.takosumi.com` (`/publish/v2/listings`, `/tcs/v2/listings`) |
| 5 | Install or connect the app and invoke MCP tools in a workspace | `takos` (`capsules/git-url` or `/api/mcp/servers`) |

---

## Step 1: Scaffold a Pure-Edge SQLite + MCP App with `@takos-inc/edge-kit@v0.1.0`

### 1.1 Generate the repository layout

Run the zero-dependency scaffold CLI with `--template sqlite-mcp`:

```sh
npx --yes github:takos-inc/takoform-edge-modules#v0.2.0 my-notes-mcp --template sqlite-mcp
cd my-notes-mcp
git init -b main
```

This creates a Takosumi-ready repository with:

- `deploy/takoform-edge-v1/` — root OpenTofu configuration, vendored `./modules/edge-sqlite-app`, and `.terraform.lock.hcl`
- `.well-known/takosumi.json` (`takosumi.com/v2.6`) — declares `launcher` (`interface.ui.surface`) and `mcp` (`mcp.server` `2025-11-25`, bound to output `mcp_url` with `oauth2` delivery)
- `.well-known/tcs.json` (`tcs.repo/v1`) and `public/icon.svg` (`safeSvg`-compliant)
- `migrations/0001_init.sql` — creates the `items (id, title, notes, created_at)` table
- `public/` — starter UI (`index.html`, `app.js`, `styles.css`, `icon.svg`)
- `scripts/build-and-pin.mjs` — 3-commit artifact staging and SHA-256 pinning helper
- `.github/workflows/ci.yml` — calls `takos-inc/takoform-edge-modules/actions/verify-edge-app@v0.2.0`

### 1.2 Install `@takos-inc/edge-kit@v0.1.0`

Build `takos-inc/edge-kit` at tag `v0.1.0` in a sibling directory (`../edge-kit`) and add it to your project:

```sh
git clone --depth 1 --branch v0.1.0 https://github.com/takos-inc/edge-kit.git ../edge-kit
(cd ../edge-kit && bun install --frozen-lockfile && bun run build)

bun init -y
bun add file:../edge-kit
```

> **Dependency note:** `file:../edge-kit` expects the built `../edge-kit` sibling checkout to exist whenever you run `bun install` or `bun build` from source. Once `@takos-inc/edge-kit` is published to your npm registry, replace the clone step with an exact pin (`bun add @takos-inc/edge-kit@0.1.0`). Because Edge `ModuleWorker/1.0.0` runs a bundled ESM file with zero `node_modules` resolution and zero `node:*`/`bun:*` builtins, Step 1.5 bundles `src/worker.ts` into a self-contained `dist/worker.mjs` before staging.

### 1.3 Implement `src/worker.ts` using `@takos-inc/edge-kit`

Create `src/worker.ts` (replacing the starter `src/worker.mjs`). It upgrades `POST /mcp` to `@takos-inc/edge-kit@v0.1.0` and enforces the **same fail-closed authentication, `Origin`, and `Content-Type` guards** on `/api/items` (`GET /api/items`, `POST /api/items`, `DELETE /api/items/:id`) so the REST API never exposes the shared `items` SQLite table unauthenticated:

```ts
import {
  authenticateRequest,
  createEdgeSqliteClient,
  createInterfaceTokenCache,
  createMcpHandler,
  createProtectedResourceMetadataResponse,
  getCanonicalOrigin,
  jsonResponse,
  problemResponse,
  safeDecodePathParam,
  toolError,
  toolJson,
  type AnySqliteBinding,
} from "@takos-inc/edge-kit";

interface Env {
  DB: AnySqliteBinding;
  APP_TITLE?: string;
  APP_URL?: string;
  APP_WORKSPACE_ID?: string;
  APP_CAPSULE_ID?: string;
  OIDC_ISSUER_URL?: string;
  MCP_AUTH_TOKEN?: string;
}

interface NoteRow {
  id: number;
  title: string;
  notes: string;
  created_at: string;
}

const tokenCache = createInterfaceTokenCache({ ttlMs: 30_000, maxEntries: 256 });

function isLoopbackHttp(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const { protocol, hostname } = new URL(raw);
    return (
      protocol === "http:" &&
      (hostname === "127.0.0.1" ||
        hostname === "localhost" ||
        hostname === "::1" ||
        hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

function isAllowedOrigin(request: Request, expectedOrigin: string): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite.trim().toLowerCase() === "cross-site") {
    return false;
  }
  const originHeader = request.headers.get("origin");
  if (originHeader === null) return true;
  if (originHeader.trim().toLowerCase() === "null") return false;
  try {
    return new URL(originHeader).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function hasJsonContentType(request: Request): boolean {
  const raw = request.headers.get("content-type");
  if (!raw) return false;
  return raw.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = getCanonicalOrigin(request, env.APP_URL);
    const appTitle = env.APP_TITLE || "My Notes MCP";
    const allowInsecureLocalhost =
      isLoopbackHttp(env.OIDC_ISSUER_URL) && isLoopbackHttp(origin);
    const db = createEdgeSqliteClient(env.DB);

    const authorize = (req: Request) =>
      authenticateRequest(req, {
        ...(env.MCP_AUTH_TOKEN ? { staticToken: env.MCP_AUTH_TOKEN } : {}),
        ...(env.OIDC_ISSUER_URL && env.APP_WORKSPACE_ID && env.APP_CAPSULE_ID
          ? {
              interfaceOAuth: {
                issuerUrl: env.OIDC_ISSUER_URL,
                expectedAudience: `${origin}/mcp`,
                workspaceId: env.APP_WORKSPACE_ID,
                capsuleId: env.APP_CAPSULE_ID,
                requiredScope: "mcp.invoke",
                // Bypass positive cache on loopback so mcp:smoke verifies immediate 401 revocation
                ...(!allowInsecureLocalhost ? { cache: tokenCache } : {}),
                allowInsecureLocalhost,
              },
            }
          : {}),
        ...(env.OIDC_ISSUER_URL
          ? {
              resourceMetadataUrl: `${origin}/.well-known/oauth-protected-resource/mcp`,
              scope: "mcp.invoke",
            }
          : {}),
      });

    if (request.method === "GET" && url.pathname === "/healthz") {
      return jsonResponse({ ok: true, app: appTitle });
    }

    // RFC 9728 OAuth 2.0 Protected Resource Metadata (origin-root + path-inserted)
    if (
      request.method === "GET" &&
      (url.pathname === "/.well-known/oauth-protected-resource" ||
        url.pathname === "/.well-known/oauth-protected-resource/mcp")
    ) {
      if (!env.OIDC_ISSUER_URL) {
        return problemResponse({ status: 404, title: "OAuth issuer not configured" });
      }
      return createProtectedResourceMetadataResponse({
        resource: `${origin}/mcp`,
        authorizationServers: [env.OIDC_ISSUER_URL],
        scopesSupported: ["mcp.invoke"],
        allowInsecureLocalhost,
      });
    }

    // Streamable-HTTP MCP (2025-11-25) protected by Takosumi v2.6 Interface OAuth
    if (url.pathname === "/mcp") {
      const mcp = createMcpHandler({
        serverInfo: {
          name: "my-notes-mcp",
          version: "0.1.0",
          title: appTitle,
        },
        ...(env.APP_URL ? { canonicalAppUrl: env.APP_URL } : {}),
        authorize,
        tools: [
          {
            name: "list_items",
            description: "List recent notes stored in Edge SQLite.",
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: "object",
              additionalProperties: false,
              properties: {
                limit: { type: "integer", minimum: 1, maximum: 100 },
              },
            },
            handler: async (args) => {
              const limit = typeof args.limit === "number" ? args.limit : 20;
              // db.query() returns Promise<T[]> directly (read-only)
              const items = await db.query<NoteRow>(
                "SELECT id, title, notes, created_at FROM items ORDER BY id DESC LIMIT ?1",
                [limit],
              );
              return toolJson({ items });
            },
          },
          {
            name: "create_item",
            description: "Create a new note in Edge SQLite and return the saved row.",
            annotations: { destructiveHint: false, idempotentHint: false },
            inputSchema: {
              type: "object",
              additionalProperties: false,
              required: ["title"],
              properties: {
                title: { type: "string", minLength: 1, maxLength: 200 },
                notes: { type: "string", maxLength: 4000 },
              },
            },
            handler: async (args) => {
              const title = String(args.title).trim();
              if (!title) return toolError("title must not be blank");
              const notes = typeof args.notes === "string" ? args.notes : "";
              // Route RETURNING writes through db.execute() — Edge query() is rollback-only
              const res = await db.execute<NoteRow>(
                "INSERT INTO items (title, notes, created_at) VALUES (?1, ?2, ?3) RETURNING id, title, notes, created_at",
                [title, notes, new Date().toISOString()],
              );
              return toolJson({ item: res.rows[0] ?? null });
            },
          },
        ],
      });
      return mcp(request);
    }

    // Authenticated REST API protecting the shared `items` table (never expose unauthenticated!)
    if (url.pathname === "/api/items" || url.pathname.startsWith("/api/items/")) {
      if (!isAllowedOrigin(request, origin)) {
        return problemResponse({ status: 403, title: "Forbidden", detail: "Invalid Origin" });
      }
      const authResult = await authorize(request);
      if (!authResult.ok) {
        return authResult.response;
      }

      if (url.pathname === "/api/items" && request.method === "GET") {
        const items = await db.query<NoteRow>(
          "SELECT id, title, notes, created_at FROM items ORDER BY id DESC LIMIT 100",
        );
        return jsonResponse({ app: appTitle, items });
      }

      if (url.pathname === "/api/items" && request.method === "POST") {
        if (!hasJsonContentType(request)) {
          return problemResponse({
            status: 415,
            title: "Unsupported Media Type",
            detail: "Content-Type must be application/json",
          });
        }
        const body = (await request.json().catch(() => null)) as {
          title?: unknown;
          notes?: unknown;
        } | null;
        const title = typeof body?.title === "string" ? body.title.trim() : "";
        const notes = typeof body?.notes === "string" ? body.notes : "";
        if (!title) {
          return problemResponse({
            status: 400,
            title: "Bad Request",
            detail: "title is required",
          });
        }
        const res = await db.execute<NoteRow>(
          "INSERT INTO items (title, notes, created_at) VALUES (?1, ?2, ?3) RETURNING id, title, notes, created_at",
          [title, notes, new Date().toISOString()],
        );
        return jsonResponse({ item: res.rows[0] ?? null }, 201);
      }

      if (url.pathname.startsWith("/api/items/") && request.method === "DELETE") {
        const decoded = safeDecodePathParam(url.pathname.slice("/api/items/".length));
        const id = decoded.ok ? Number(decoded.value) : Number.NaN;
        if (!Number.isInteger(id) || id <= 0) {
          return problemResponse({ status: 400, title: "Bad Request", detail: "invalid item id" });
        }
        await db.execute("DELETE FROM items WHERE id = ?1", [id]);
        return jsonResponse({ ok: true, id });
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return problemResponse({ status: 404, title: "Not Found" });
    }

    // Returning 404 on GET/HEAD delegates matching static paths to StaticAssetBundle
    return new Response("Not Found", { status: 404 });
  },
};
```

Key `@takos-inc/edge-kit@v0.1.0` details to keep straight:

- `db.query<T>(sql, params?)` returns `Promise<T[]>` and runs inside an always-rolled-back read transaction on `SQLiteDatabase/1.0.0`.
- `db.execute<T>(sql, params?)` returns `Promise<{ rows: T[], rowsWritten: number }>` and `db.transaction(statements)` commits 1..100 atomic statements. Use `execute()` or `transaction()` for all writes, including `INSERT ... RETURNING`.
- `createMcpHandler` is fail-closed by default and validates `MCP-Protocol-Version` (`2025-11-25`, `2025-06-18`), DNS-rebinding `Origin`, bounded request bodies, and strict JSON-RPC 2.0 framing.
- `authenticateRequest` verifies `Authorization: Bearer taksrv_*` against `${issuerUrl}/oauth/userinfo` (optionally using the 30-second positive-only `tokenCache` in production) and checks `token_use === "interface_oauth"`, exact `aud`, `requiredScope`, `workspaceId`, and `capsuleId`.
- **Do not pass `OIDC_OWNER_SUB` as `interfaceOAuth.ownerSub`:** `ownerSubject` from `identity.oidc` is derived pairwise for your app's OIDC browser client, whereas a workspace `InterfaceBinding` (`subject: { source: "installing_principal" }`) carries the installing principal's identity. Scoping `interfaceOAuth` by `workspaceId`, `capsuleId`, `expectedAudience`, and `requiredScope` authorizes every bound workspace principal without subject mismatches.

### 1.4 Verify Takosumi v2.6 Workspace & OIDC inputs for production deploys

`create-takosumi-app --template sqlite-mcp` scaffolds `APP_WORKSPACE_ID`, `APP_CAPSULE_ID`, and `identity.oidc` inputs by default. Confirm `deploy/takoform-edge-v1/variables.tf` declares these five variables (add them if upgrading an older repository):

```hcl
variable "app_workspace_id" {
  description = "Takosumi Workspace ID injected during workspace install."
  type        = string
  default     = ""
  nullable    = false
}

variable "app_capsule_id" {
  description = "Takosumi Capsule ID injected during workspace install."
  type        = string
  default     = ""
  nullable    = false
}

variable "oidc_issuer_url" {
  description = "Takosumi Accounts OIDC issuer URL delivered via identity.oidc."
  type        = string
  default     = ""
  nullable    = false
}

variable "oidc_client_id" {
  description = "Takosumi Accounts OIDC client ID delivered via identity.oidc (for optional browser login)."
  type        = string
  default     = ""
  nullable    = false
}

variable "oidc_owner_sub" {
  description = "Workspace owner pairwise subject delivered via identity.oidc (for optional browser login only)."
  type        = string
  default     = ""
  nullable    = false
}
```

Pass the non-empty runtime vars into `module "app"` in `deploy/takoform-edge-v1/main.tf`:

```hcl
  vars = merge(
    { APP_TITLE = var.app_title },
    var.app_workspace_id != "" ? { APP_WORKSPACE_ID = var.app_workspace_id } : {},
    var.app_capsule_id != "" ? { APP_CAPSULE_ID = var.app_capsule_id } : {},
    var.oidc_issuer_url != "" ? { OIDC_ISSUER_URL = var.oidc_issuer_url } : {},
  )
```

In `.well-known/takosumi.json`, append all five complete `inputs[]` entries (every entry must include `name`, `source`, `type`, and bilingual `label` to pass `verify-edge-app`) and add the `requires` array under `install.modules["deploy/takoform-edge-v1"]`:

```json
{
  "name": "app_workspace_id",
  "source": { "kind": "workspace_id" },
  "type": "string",
  "label": { "en": "Workspace ID", "ja": "ワークスペースID" }
},
{
  "name": "app_capsule_id",
  "source": { "kind": "capsule_id" },
  "type": "string",
  "label": { "en": "Capsule ID", "ja": "カプセルID" }
},
{
  "name": "oidc_issuer_url",
  "source": { "kind": "module_default" },
  "type": "string",
  "format": "url",
  "label": { "en": "Takosumi Accounts issuer", "ja": "Takosumi Accounts 発行者" },
  "advanced": true
},
{
  "name": "oidc_client_id",
  "source": { "kind": "module_default" },
  "type": "string",
  "label": { "en": "Takosumi Accounts client ID", "ja": "Takosumi Accounts クライアントID" },
  "advanced": true
},
{
  "name": "oidc_owner_sub",
  "source": { "kind": "module_default" },
  "type": "string",
  "label": { "en": "Owner account subject", "ja": "オーナーアカウントID" },
  "advanced": true
}
```

And add `"requires"` alongside `"inputs"` and `"interfaces"`:

```json
"requires": [
  {
    "kind": "identity.oidc",
    "callbackPath": "/api/auth/callback",
    "scopes": ["openid", "profile", "email"],
    "originOutput": "launch_url",
    "deliver": {
      "variables": {
        "issuerUrl": "oidc_issuer_url",
        "clientId": "oidc_client_id",
        "ownerSubject": "oidc_owner_sub"
      }
    }
  }
]
```

> **Scope note:** This tutorial focuses on **Interface OAuth (`taksrv_*`) for `POST /mcp`**. If your web UI also authenticates browser users with Authorization Code + PKCE, implement `/api/auth/login` and `/api/auth/callback` in your Worker using `oidc_client_id` and `oidc_owner_sub` (which `takosumi-dev-server` also simulates locally via `/oauth/authorize` and `/oauth/token`).

### 1.5 Bundle the Worker for Pure-Edge deployment

Bundle `src/worker.ts` into a self-contained ESM entrypoint (zero external imports):

```sh
bun build src/worker.ts --target=browser --format=esm --outfile=dist/worker.mjs
```

---

## Step 2: Run & Test Locally with `takosumi-dev-server`

### 2.1 Add a local Bun runner backed by `@takos-inc/edge-kit/testing`

Create `scripts/local-dev.ts` to run your Worker locally against `@takos-inc/edge-kit/testing`'s strict Edge `SQLiteDatabase/1.0.0` mock (plus local static file fallback for `public/` so `http://127.0.0.1:8787/` also renders the UI):

```ts
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createMockEdgeSqlite } from "@takos-inc/edge-kit/testing";
import worker from "../src/worker.ts";

const publicDir = path.resolve(import.meta.dir, "../public");
const schemaSql = readFileSync(
  new URL("../migrations/0001_init.sql", import.meta.url),
  "utf8",
);
const sqlite = await createMockEdgeSqlite({ schemaSql });
const port = Number(process.env.PORT ?? "8787");

const env = {
  DB: sqlite.db,
  APP_TITLE: process.env.APP_TITLE ?? "My Notes MCP",
  APP_URL: process.env.APP_URL ?? `http://127.0.0.1:${port}`,
  APP_WORKSPACE_ID: process.env.APP_WORKSPACE_ID ?? "ws_local",
  APP_CAPSULE_ID: process.env.APP_CAPSULE_ID ?? "cap_notes_01",
  OIDC_ISSUER_URL: process.env.OIDC_ISSUER_URL ?? "http://127.0.0.1:8792",
  MCP_AUTH_TOKEN: process.env.MCP_AUTH_TOKEN,
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const res = await worker.fetch(request, env);
    if (res.status === 404 && (request.method === "GET" || request.method === "HEAD")) {
      const reqPath = new URL(request.url).pathname;
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/u, "");
      const candidate = path.resolve(publicDir, rel);
      if (candidate.startsWith(`${publicDir}${path.sep}`) && existsSync(candidate)) {
        return new Response(Bun.file(candidate));
      }
    }
    return res;
  },
});

console.log(`Local Worker listening on http://127.0.0.1:${server.port}`);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.stop(true);
    sqlite.close();
    process.exit(0);
  });
}
```

### 2.2 Start `takosumi-dev-server` (Terminal 1)

In a separate terminal, clone `takosumi-dev-server` **beside** (never inside) `my-notes-mcp` and start it on loopback (`http://127.0.0.1:8792`, bootstrap token `takosumi-dev-token`):

```sh
git clone https://github.com/takos-inc/takosumi-dev-server.git ../takosumi-dev-server
cd ../takosumi-dev-server
bun install --frozen-lockfile
bun run dev
```

If you change the port with `TAKOSUMI_DEV_PORT=<port>`, update the `http://127.0.0.1:8792` URLs below and pass `--dev-server http://127.0.0.1:<port>` to `bun run mcp:smoke`.

### 2.3 Start your local Worker (Terminal 2)

From `my-notes-mcp`, start `scripts/local-dev.ts` pointing at `takosumi-dev-server`:

```sh
APP_URL=http://127.0.0.1:8787 \
APP_WORKSPACE_ID=ws_local \
APP_CAPSULE_ID=cap_notes_01 \
OIDC_ISSUER_URL=http://127.0.0.1:8792 \
bun run scripts/local-dev.ts
```

Check `curl -fsS http://127.0.0.1:8787/healthz` (unauthenticated requests to `/mcp` and `/api/items` fail closed with HTTP `401`; use a minted `taksrv_dev_*` bearer token or wire browser OIDC session cookies before exposing `/api/items` to the UI).

### 2.4 Register the `mcp.server` fixture and run `bun run mcp:smoke` (Terminal 3)

Register the local `mcp.server` (`2025-11-25`) Interface and OAuth2 Binding in `takosumi-dev-server`:

```sh
OWNER_SUB=$(curl -fsS -H 'Authorization: Bearer takosumi-dev-token' \
  'http://127.0.0.1:8792/_dev/subjects?clientId=my-notes-mcp-local' | jq -r '.pairwiseSubject')

IFACE_ID=$(curl -fsS -X POST http://127.0.0.1:8792/api/v1/interfaces \
  -H 'Authorization: Bearer takosumi-dev-token' \
  -H 'Content-Type: application/json' \
  -d '{
    "workspaceId": "ws_local",
    "name": "my-notes-mcp.mcp",
    "key": "mcp",
    "ownerRef": { "kind": "Capsule", "id": "cap_notes_01" },
    "spec": {
      "type": "mcp.server",
      "version": "2025-11-25",
      "document": { "transport": "streamable-http" },
      "inputs": {
        "endpoint": { "source": "literal", "value": "http://127.0.0.1:8787/mcp" }
      },
      "access": { "visibility": "workspace", "resourceUriInput": "endpoint" }
    }
  }' | jq -r '.metadata.id')

curl -fsS -X POST "http://127.0.0.1:8792/api/v1/interfaces/${IFACE_ID}/bindings" \
  -H 'Authorization: Bearer takosumi-dev-token' \
  -H 'Content-Type: application/json' \
  -d "{
    \"subjectRef\": { \"kind\": \"Principal\", \"id\": \"${OWNER_SUB}\" },
    \"permissions\": [\"mcp.invoke\"],
    \"delivery\": { \"type\": \"oauth2\" }
  }" >/dev/null
```

Run `takosumi-dev-server`'s built-in smoke checker from `../takosumi-dev-server`:

```sh
cd ../takosumi-dev-server
bun run mcp:smoke -- \
  --mcp-url http://127.0.0.1:8787/mcp \
  --workspace-id ws_local \
  --capsule-id cap_notes_01 \
  --interface-key mcp \
  --client-id my-notes-mcp-local
```

Expected output:

```text
MCP smoke check passed (2025-11-25)
  MCP endpoint:   http://127.0.0.1:8787/mcp
  Dev server:     http://127.0.0.1:8792
  Interface:      ifc_... (revision 1)
  Binding:        ifb_... (scope mcp.invoke)
  Subject:        tsub_...
  Tools (2):      list_items, create_item
  Revocation:     verified fail-closed HTTP 401
```

`bun run mcp:smoke` verifies:
1. RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`).
2. Unauthenticated `POST /mcp` returns HTTP `401` and RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`) matches the MCP resource URL and issuer.
3. A short-lived `taksrv_dev_*` token verifies through `/oauth/userinfo` and completes the Streamable-HTTP lifecycle (`initialize` -> `notifications/initialized` -> `tools/list`).
4. Revoking the token immediately causes `POST /mcp` to fail closed with HTTP `401`.

### 2.5 Run a full MCP `2025-11-25` tool invocation with `taksrv_dev_*`

Mint a token and run the compliant Streamable-HTTP lifecycle (`initialize` -> `notifications/initialized` -> `tools/call` for `create_item` and `list_items`):

```sh
TOKEN=$(curl -fsS -X POST http://127.0.0.1:8792/_dev/interface-tokens \
  -H 'Authorization: Bearer takosumi-dev-token' \
  -H 'Content-Type: application/json' \
  -d '{
    "workspaceId": "ws_local",
    "capsuleId": "cap_notes_01",
    "interfaceKey": "mcp",
    "aud": "http://127.0.0.1:8787/mcp",
    "scope": "mcp.invoke",
    "clientId": "my-notes-mcp-local"
  }' | jq -r '.access_token')

curl -fsS -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer ${TOKEN}" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'

curl -fsS -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer ${TOKEN}" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'

curl -fsS -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer ${TOKEN}" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_item","arguments":{"title":"Hello Edge MCP","notes":"Stored in Edge SQLite"}}}'

curl -fsS -X POST http://127.0.0.1:8787/mcp \
  -H "Authorization: Bearer ${TOKEN}" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_items","arguments":{"limit":5}}}'
```

---

## Step 3: Pin Immutable Artifacts (3 Commits) & Verify in CI

### 3.1 Confirm your minimal CI workflow (`verify-edge-app@v0.2.0`)

`create-takosumi-app` generates `.github/workflows/ci.yml` calling the reusable composite action `takos-inc/takoform-edge-modules/actions/verify-edge-app@v0.2.0` (with strict `require-pinned` enabled automatically on `v*` release tags):

```yaml
name: CI
on:
  push:
    branches: [main]
    tags: ["v*"]
  pull_request:
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: takos-inc/takoform-edge-modules/actions/verify-edge-app@v0.2.0
        with:
          require-pinned: ${{ startsWith(github.ref, 'refs/tags/v') }}
```

Available inputs on `takos-inc/takoform-edge-modules/actions/verify-edge-app@v0.2.0`:

| Input | Default | Purpose |
| --- | --- | --- |
| `working-directory` | `.` | Repository root relative to workspace |
| `module-path` | `""` | Override OpenTofu module directory (defaults to `.well-known/tcs.json` `modulePath` or `deploy/takoform-edge-v1`) |
| `run-tofu-validate` | `"true"` | Run `tofu fmt -check -recursive`, `tofu init -backend=false -lockfile=readonly`, and `tofu validate` |
| `tofu-version` | `"1.11.0"` | OpenTofu version to install |
| `allow-unpinned` | `"false"` | Permit unpinned URLs during pre-pin development |
| `require-pinned` | `"false"` | Release mode: require `artifacts/*-manifest.json` files to exist and validate that present `*_manifest_url`/`*_manifest_sha256` defaults in `variables.tf` use immutable 40-hex `raw.githubusercontent.com` URLs and match the committed manifest SHA-256 digests |

### 3.2 Run the 3-commit immutable `raw.githubusercontent.com` SHA pin

Pinning every manifest and payload URL to an immutable 40-character Git commit SHA on `raw.githubusercontent.com` serves direct HTTP `200` responses with `identity` encoding and zero redirects (satisfying both the `WorkerBundle/1.0.0` spec and Takoserver's strict zero-redirect fetch policy).

Return to `my-notes-mcp` and replace `OWNER/my-notes-mcp` with your GitHub repository:

```sh
cd ../my-notes-mcp

# 1. Build the Pure-Edge Worker bundle, stage artifacts, and create Commit 1
bun build src/worker.ts --target=browser --format=esm --outfile=dist/worker.mjs
node scripts/build-and-pin.mjs stage \
  --worker dist/worker.mjs \
  --assets public \
  --migrations migrations

git add -A
git commit -m "build: stage worker bundle, static assets, and SQL migrations"

# 2. Generate immutable manifests referencing Commit 1's 40-hex SHA (Commit 2)
PAYLOAD_SHA="$(git rev-parse HEAD)"
node scripts/build-and-pin.mjs manifests --repo OWNER/my-notes-mcp --sha "$PAYLOAD_SHA"

git add deploy/takoform-edge-v1/artifacts/*-manifest.json
git commit -m "build: pin edge artifact manifests"

# 3. Pin Commit 2's manifest URLs and SHA-256 digests in variables.tf (Commit 3)
MANIFEST_SHA="$(git rev-parse HEAD)"
node scripts/build-and-pin.mjs pin --repo OWNER/my-notes-mcp --sha "$MANIFEST_SHA"

git add deploy/takoform-edge-v1/variables.tf
git commit -m "release: pin manifest defaults in variables.tf"
```

Run the exact CI verifier locally before pushing:

```sh
git clone --depth 1 --branch v0.2.0 \
  https://github.com/takos-inc/takoform-edge-modules.git ../takoform-edge-modules

node ../takoform-edge-modules/scripts/verify-edge-app.mjs . \
  --run-tofu-validate \
  --require-pinned
```

Push `main` and tag `v0.1.0` so `raw.githubusercontent.com` URLs resolve and GitHub Actions runs with `require-pinned: true`:

```sh
git remote add origin https://github.com/OWNER/my-notes-mcp.git
git push -u origin main
git tag -a v0.1.0 -m "v0.1.0"
git push origin v0.1.0
```

---

## Step 4: Submit to Takosumi Store (`takosumi-store`) and Verify Catalog Conformance

### 4.1 Understand the TCS 2.0 Store boundary

Takosumi Store implements the open **Takosumi Capsule Store (TCS) 2.0** read contract:

- **`.well-known/tcs.json`** provides optional presentation hints (including `iconUrl`, which the Store validates with `safeSvg` and rehosts under `/icons/<sha256>` when its managed icon bucket is configured).
- **`.well-known/takosumi.json`** is owned by the Takosumi installer; the Store never fetches, validates, persists, or returns it.
- **A TCS 2.0 listing identifies only `{ source: { git, path? } }`** plus localized display metadata (`name`, `description`, `badge`, `category`, `tags`, `suggestedName`). It never carries `ref`, `resolvedCommit`, `kind`, `surface`, `provider`, `inputs`, `installExperience`, or `outputAllowlist`.
- **Category derivation:** `listing-validate.ts` derives `category` from the first entry in `tags` (falling back to explicit `category` or `"general"`), so put your primary category tag first in `tags`.

### 4.2 Publish your listing

1. Sign in to **[store.takosumi.com](https://store.takosumi.com)** with Takosumi Accounts OIDC and claim your publisher handle (`SCOPE`).
2. Because the Store web UI creates repository-root listings (omitting `source.path`), use the authenticated `POST /publish/v2/listings` API when you want the listing to carry the non-root module path `deploy/takoform-edge-v1` (or submit via the web UI and let the Takosumi installer discover `deploy/takoform-edge-v1` from `.well-known/takosumi.json`):

```json
{
  "source": {
    "git": "https://github.com/OWNER/my-notes-mcp",
    "path": "deploy/takoform-edge-v1"
  },
  "category": "productivity",
  "tags": ["productivity", "edge", "sqlite", "mcp"],
  "suggestedName": "my-notes-mcp",
  "name": {
    "en": "My Notes MCP",
    "ja": "My Notes MCP"
  },
  "description": {
    "en": "Pure-Edge SQLite notes app with a Streamable-HTTP MCP (2025-11-25) server.",
    "ja": "SQLite と Streamable-HTTP MCP (2025-11-25) サーバーを備えた Pure-Edge メモアプリです。"
  },
  "badge": {
    "en": "Edge",
    "ja": "Edge完結"
  }
}
```

Omit `iconUrl` so the Store discovers `public/icon.svg` from `.well-known/tcs.json` (and rehosts it when icon rehosting is enabled on the Store server). Record the returned `scope` and `slug` from the creation response.

### 4.3 Verify public TCS 2.0 catalog conformance

All TCS 2.0 read endpoints are unauthenticated `GET` routes with open CORS (`Access-Control-Allow-Origin: *`):

```sh
SCOPE="your-handle"
SLUG="my-notes-mcp"

# 1. Confirm TCS 2.0 server contract
curl -fsS "https://store.takosumi.com/tcs/v2/server-info" | jq '.spec'

# 2. Fetch your published listing and inspect source + iconUrl
curl -fsS "https://store.takosumi.com/tcs/v2/listings/${SCOPE}/${SLUG}" \
  | jq '{id, source, iconUrl, category, tags}'

# 3. Verify README endpoint (returns JSON { markdown, sourceUrl })
curl -fsS "https://store.takosumi.com/tcs/v2/listings/${SCOPE}/${SLUG}/readme" \
  | jq -r '.markdown' | head -c 200
```

Confirm `source.git` matches `https://github.com/OWNER/my-notes-mcp`, `category` is `"productivity"`, and (when present) `iconUrl` returns HTTP `200`.

---

## Step 5: Connect and Invoke MCP Tools from `takos`

### Path A: Install as a Takosumi App in Your Workspace (Recommended)

Installing via Takosumi is the standard path for apps using `@takos-inc/edge-kit`'s Takosumi Interface OAuth: Takosumi provisions your Edge SQLite + Worker stack, injects `APP_WORKSPACE_ID` and `APP_CAPSULE_ID` from install-context inputs (`workspace_id`, `capsule_id`) alongside `OIDC_ISSUER_URL` via `identity.oidc`, activates the `mcp.server` interface (`mcp_url`) with `oauth2` delivery, and exposes your tools in the workspace agent's `toolbox`.

1. Open your Store listing and follow the install handoff into Takosumi (or open **Install from Git URL** in your Takos workspace). The Store handoff passes the repository URL (and optional module path) — select tag **`v0.1.0`** and module path **`deploy/takoform-edge-v1`** explicitly in the installer.
2. Under the hood, Takos runs Takosumi's two-step reviewable install flow:
   - **Plan:** `POST /api/spaces/${SPACE_ID}/capsules/git-url/plan` (with `Idempotency-Key` header and `{ "git_url": "https://github.com/OWNER/my-notes-mcp", "ref": "v0.1.0", "module_path": "deploy/takoform-edge-v1" }`) scans the immutable tag and reads `.well-known/takosumi.json`.
   - **Review:** Inspect the planned `takos-inc/edge` resources, outputs (`launch_url`, `app_url`, `mcp_url`), and declared UI/MCP interfaces.
   - **Apply:** `POST /api/spaces/${SPACE_ID}/capsules/git-url/apply` (passing the `expected` reference returned by `plan`) runs OpenTofu and creates the `Interface` and `InterfaceBinding` records.
3. Open a chat in the workspace and ask the agent to save a note ("Save a note titled 'Launch Checklist'") or list saved notes — the agent invokes `create_item` and `list_items` using short-lived `taksrv_*` Interface OAuth tokens verified by `@takos-inc/edge-kit`.

### Path B: Connect an External MCP Server to Takos

Path A is required for `@takos-inc/edge-kit`'s Takosumi Interface OAuth (`taksrv_*` tokens verified via `${issuerUrl}/oauth/userinfo` against workspace/capsule claims). If you instead deploy a standalone MCP server backed by an external OAuth 2.1 authorization server — one that supports RFC 8414/OIDC discovery, RFC 9207 (`authorization_response_iss_parameter_supported`), PKCE `S256`, and client registration (with a Worker `authorize` handler that verifies that issuer's access tokens) — register it directly in your Takos workspace:

1. Register the server (the `name` must match `^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`):

```sh
TAKOS_ORIGIN="https://<your-takos-origin>"
SPACE_ID="<your-space-id>"

curl -fsS -X POST "${TAKOS_ORIGIN}/api/mcp/servers?workspaceId=${SPACE_ID}" \
  -H "Cookie: <session-cookie>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "my-notes-mcp",
    "url": "https://<your-worker-host>/mcp",
    "scope": "mcp.invoke"
  }'
```

2. When the response returns `data.status: "pending_oauth"`, open `data.auth_url` in a browser to complete OAuth 2.1 PKCE (`/api/mcp/oauth/start` -> `/api/mcp/oauth/callback`). Credentials are encrypted at rest with `ENCRYPTION_KEY`.
3. Look up the created server ID (`POST /api/mcp/servers` returns `status`, `name`, `url`, and optional `auth_url`, not `id`), inspect discovered tools, and enable the tools you want. Newly discovered external MCP tools are **disabled by default**:

```sh
# 1. Look up the server ID by name
SERVER_ID=$(curl -fsS "${TAKOS_ORIGIN}/api/mcp/servers?workspaceId=${SPACE_ID}" \
  -H "Cookie: <session-cookie>" \
  | jq -r '.data[] | select(.name == "my-notes-mcp") | .id')

# 2. List discovered tools and read each tool's 64-hex schema_hash
curl -fsS "${TAKOS_ORIGIN}/api/mcp/servers/${SERVER_ID}/tools?workspaceId=${SPACE_ID}" \
  -H "Cookie: <session-cookie>"

# 3. Enable create_item with explicit per-call human confirmation
curl -fsS -X PATCH "${TAKOS_ORIGIN}/api/mcp/servers/${SERVER_ID}/tools/create_item?workspaceId=${SPACE_ID}" \
  -H "Cookie: <session-cookie>" \
  -H "Content-Type: application/json" \
  -d '{
    "enabled": true,
    "schema_hash": "<64-hex-schema-hash>",
    "invocation_policy": "confirm_each_time"
  }'
```

4. When a tool with `"confirm_each_time"` pauses an agent run, list pending confirmations, review `server_name`, `tool_name`, `requested_run_id`, and `arguments` to select the exact `CONFIRMATION_ID`, and then approve or deny it:

```sh
# Inspect pending confirmations and verify the exact invocation before approving
curl -fsS "${TAKOS_ORIGIN}/api/mcp/tool-confirmations?workspaceId=${SPACE_ID}" \
  -H "Cookie: <session-cookie>" \
  | jq '.data[] | {id, server_name, tool_name, requested_run_id, arguments}'

CONFIRMATION_ID="<verified-confirmation-id>"

curl -fsS -X POST "${TAKOS_ORIGIN}/api/mcp/tool-confirmations/${CONFIRMATION_ID}/decision?workspaceId=${SPACE_ID}" \
  -H "Cookie: <session-cookie>" \
  -H "Content-Type: application/json" \
  -d '{"decision":"approve"}'
```

> **SSRF safety boundary:** Takos validates outbound MCP URLs fail-closed and rejects loopback (`127.0.0.1`, `localhost`), RFC 1918 private networks, link-local, and cloud metadata addresses. Use `takosumi-dev-server` + `bun run mcp:smoke` (Step 2) for loopback testing, and connect a public HTTPS deployment in Takos.

---

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `mcp:smoke` fails revocation with `expected HTTP 401 ... got HTTP 200` | `createInterfaceTokenCache` cached the just-revoked `taksrv_dev_*` token | Omit `cache` on loopback (`!allowInsecureLocalhost`) so local verification checks `/oauth/userinfo` live |
| Production MCP calls return HTTP `401` for the workspace installer | Passed `OIDC_OWNER_SUB` as `interfaceOAuth.ownerSub` | Remove `ownerSub` from `interfaceOAuth`; workspace/capsule + audience + scope checks match `InterfaceBinding` principals |
| `list_items` returns `{}` or `undefined` rows | Accessing `.rows` on `db.query()` | `db.query<T>()` returns `Promise<T[]>` directly; only `db.execute<T>()` returns `Promise<{ rows, rowsWritten }>` |
| `INSERT ... RETURNING` does not persist on Edge | Called `db.query()` instead of `db.execute()` | Always route writes (including `RETURNING`) through `db.execute()` or `db.transaction()` |
| Worker fails at Edge boot or fails `verify-edge-app` | Unbundled npm import or `node:*`/`bun:*` builtin (`verify-edge-app` scans `node:`/`bun:` imports; Edge Workers also reject bare specifiers at runtime) | Bundle with `bun build src/worker.ts --target=browser --format=esm --outfile=dist/worker.mjs` before `build-and-pin.mjs stage` |
| `verify-edge-app --require-pinned` rejects manifest URL | URL points to `main` or placeholder all-zero SHA | Complete all 3 commits (`stage` -> `manifests --sha` -> `pin --sha`) with 40-character lowercase Git commit SHAs |

## Related Documentation

- [Publish Your App to Takosumi Store in 5 Minutes](publish-in-5-minutes.md) — fast-path reference for `static`, `worker`, and `sqlite-mcp` templates
- [`@takos-inc/edge-kit`](https://github.com/takos-inc/edge-kit) — SQLite, ObjectBucket, Interface OAuth, MCP `2025-11-25`, and conformance testing mocks
- [`takosumi-dev-server`](https://github.com/takos-inc/takosumi-dev-server) — loopback OIDC and Interface OAuth fixture server
- [Edge Forms `1.0.0` Specifications](https://edge.forms.takoform.com/) — canonical contracts for all 19 Edge Forms and 23 Edge Meters
- [Takosumi Documentation](https://takosumi.com/docs/) — Workspace installation, Capsules, and Interface OAuth architecture
