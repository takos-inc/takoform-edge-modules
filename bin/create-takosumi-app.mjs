#!/usr/bin/env node
/**
 * Zero-dependency scaffold CLI for Takosumi / Takoform Edge 1.0.0 apps.
 *
 * Usage:
 *   create-takosumi-app <app-name> --template static|worker|sqlite-mcp [--dir <out>] [--action-ref <ref>] [--force]
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_NAME_RE = /^[a-z][a-z0-9-]{1,50}[a-z0-9]$/u;
export const VALID_TEMPLATES = Object.freeze(["static", "worker", "sqlite-mcp"]);
export const DEFAULT_ACTION_REF = "v0.2.0";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EDGE_PROVIDER_LOCKFILE = `# This file is maintained automatically by "tofu init".
# Manual edits may be lost in future updates.

provider "registry.opentofu.org/takos-inc/edge" {
  version     = "1.0.1"
  constraints = "~> 1.0"
  hashes = [
    "h1:+kI1ppOAWpReQcXFGyePiz1tG0ZjWGh3P5+tHN6686Y=",
    "h1:1lssSlF+6Ox5avWWhlCn0lJNlk3g1ZF4lL6+KBD36mY=",
    "h1:Bwlpqx+K7q60dV2oJ3Y96nowqaelJhEP4cvPfsLwKho=",
    "h1:VCWplO8Q2/xKOiTn7RabFzQ94ije2GFCmwJwRmJFP5I=",
    "h1:dY23ZKhNXcC/xEbiRNwwP2K+xSa0/dDnfiS+VjcCZmI=",
    "h1:pEHE+3qdRqjEtpWuxU2GKDmcPNpd2TqOtT0EfjeToOU=",
    "h1:tk1IDgqExe4ZjVpoykSYq4TghQ2ZtvQ7WEbdgb+Ln0c=",
    "h1:y/qAQy4VIE02ZpCZFnekQPLniUYiJQjniRoEovAhfzA=",
    "zh:0bf9102843cd27132014ef6ac566cc3f84b2b913d90c75b00deb9057c25894ca",
    "zh:593813f24d715b75cba67c01bc64d539611f84ec775f9cbd35b5bc57d4f1add9",
    "zh:5b8c0a4e55ff4095716aba90a06357b3ca90a8dacc323e41a532c6b11b054b6b",
    "zh:621f6155cd4640e2246f11fb79aad16173a1b1ef3394cdfedffa6b46b7cbf8a3",
    "zh:8959a4be0ad30d97beb63c305ca488e07aa1824cdb33283645d393ad9c9424d1",
    "zh:aa37b49ceeadc39e32f14af334f53f2184c66e04cf33d90df11b42b1f149be0a",
    "zh:b8ff9fc9d8e3cb0cdfca95f06841d48480caca7f2fc9bfb9b412e01494e4193c",
    "zh:e1ff5385aa6b60baf13b5913bffe993c8f7bdd0335f02980d0fb2f35e988278e",
    "zh:f809ab383cca0a5f83072981c64208cbd7fa67e986a86ee02dd2c82333221e32",
  ]
}
`;

function toDisplayTitle(appName) {
  return appName
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Vendors the selected Edge OpenTofu module locally into
 * deploy/takoform-edge-v1/modules/<moduleName>/ so Takosumi's local-only
 * module discovery parser resolves it with zero remote module dependencies.
 */
function loadVendoredModuleFiles(moduleName) {
  const srcDir = path.join(PACKAGE_ROOT, "modules", moduleName);
  const out = {};
  for (const fileName of ["main.tf", "variables.tf", "outputs.tf"]) {
    const abs = path.join(srcDir, fileName);
    if (!existsSync(abs)) {
      throw new Error(`Bundled OpenTofu module file missing: ${abs}`);
    }
    out[`deploy/takoform-edge-v1/modules/${moduleName}/${fileName}`] = readFileSync(abs, "utf8");
  }
  return out;
}

function renderGitignore() {
  return `.terraform/
*.tfstate
*.tfstate.*
*.tfplan
crash.log
crash.*.log
override.tf
override.tf.json
*_override.tf
*_override.tf.json
.terraformrc
terraform.rc
.DS_Store
node_modules/
dist/
`;
}

function renderCiWorkflow(actionRef) {
  return `name: CI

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
      - uses: takos-inc/takoform-edge-modules/actions/verify-edge-app@${actionRef}
        with:
          require-pinned: \${{ startsWith(github.ref, 'refs/tags/v') }}
`;
}

function renderSafeSvgIcon(template) {
  if (template === "static") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect width="128" height="128" rx="28" fill="#0F172A"/>
  <rect x="24" y="28" width="80" height="52" rx="10" stroke="#38BDF8" stroke-width="6"/>
  <path d="M38 96H90" stroke="#94A3B8" stroke-width="6" stroke-linecap="round"/>
  <path d="M42 54L56 64L86 42" stroke="#F8FAFC" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
  }
  if (template === "worker") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect width="128" height="128" rx="28" fill="#1E1B4B"/>
  <path d="M70 24L36 68H62L58 104L92 60H66L70 24Z" fill="#818CF8" stroke="#F8FAFC" stroke-width="4" stroke-linejoin="round"/>
</svg>
`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect width="128" height="128" rx="28" fill="#064E3B"/>
  <ellipse cx="64" cy="40" rx="34" ry="12" stroke="#6EE7B7" stroke-width="6"/>
  <path d="M30 40V64C30 70.6 45.2 76 64 76C82.8 76 98 70.6 98 64V40" stroke="#6EE7B7" stroke-width="6"/>
  <path d="M30 64V88C30 94.6 45.2 100 64 100C82.8 100 98 94.6 98 88V64" stroke="#F8FAFC" stroke-width="6"/>
</svg>
`;
}

function renderBuildAndPinScript() {
  return `#!/usr/bin/env node
/**
 * Zero-dependency build and 3-commit immutable SHA pin helper for Takosumi Edge 1.0.0 apps.
 *
 * Emits spec-compliant parameterless RFC 9110 media types for StaticAssetBundle/1.0.0,
 * closed WorkerBundle/1.0.0 media types, and ordered migrations/<file>.sql entries for
 * SQLiteMigrationSet/1.0.0.
 *
 * Usage:
 *   1) Stage built payload files (worker bundle, static assets, SQL migrations):
 *      node scripts/build-and-pin.mjs stage --assets public [--worker src/worker.mjs] [--migrations migrations]
 *      git add -A && git commit -m "build: initial app and edge artifacts"
 *
 *   2) Generate immutable JSON manifests pinned to Commit 1's 40-hex SHA:
 *      node scripts/build-and-pin.mjs manifests --repo OWNER/REPO --sha "$(git rev-parse HEAD)"
 *      git add deploy/takoform-edge-v1/artifacts/*-manifest.json && git commit -m "build: pin edge manifests"
 *
 *   3) Pin Commit 2's manifest URLs and exact SHA-256 digests into variables.tf:
 *      node scripts/build-and-pin.mjs pin --repo OWNER/REPO --sha "$(git rev-parse HEAD)"
 *      git add deploy/takoform-edge-v1/variables.tf && git commit -m "release: pin manifest defaults"
 */

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const ARTIFACT_ROOT = "deploy/takoform-edge-v1/artifacts";
const VARIABLES_FILE = "deploy/takoform-edge-v1/variables.tf";
const MAX_BUNDLE_FILES = 512;
const MAX_BUNDLE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_BUNDLE_TOTAL_BYTES = 128 * 1024 * 1024;

// Parameterless RFC 9110 media types required by StaticAssetBundle/1.0.0
const STATIC_MEDIA_TYPES = new Map([
  [".html", "text/html"],
  [".htm", "text/html"],
  [".css", "text/css"],
  [".js", "application/javascript"],
  [".mjs", "application/javascript+module"],
  [".json", "application/json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".wasm", "application/wasm"],
  [".txt", "text/plain"],
  [".xml", "application/xml"],
  [".webmanifest", "application/manifest+json"],
  [".sql", "application/sql"],
]);

const ALLOWED_FLAGS_BY_CMD = {
  stage: new Set(["worker", "assets", "migrations"]),
  manifests: new Set(["repo", "sha", "entrypoint"]),
  pin: new Set(["repo", "sha", "variables"]),
};

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function staticMediaTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MEDIA_TYPES.get(ext) ?? "application/octet-stream";
}

function workerMediaTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".mjs" || ext === ".js") return "application/javascript+module";
  if (ext === ".wasm") return "application/wasm";
  if (ext === ".txt") return "text/plain";
  return "application/octet-stream";
}

function walkFiles(dir, prefix = "") {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const abs = path.join(dir, entry.name);
    const rel = prefix ? \`\${prefix}/\${entry.name}\` : entry.name;
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push({ abs, rel, size: statSync(abs).size });
    }
  }
  return out;
}

function validateFileListCaps(files, label) {
  if (files.length === 0) {
    throw new Error(\`\${label} contains no files\`);
  }
  if (files.length > MAX_BUNDLE_FILES) {
    throw new Error(\`\${label} allows at most \${MAX_BUNDLE_FILES} files; found \${files.length}\`);
  }
  let totalBytes = 0;
  for (const file of files) {
    totalBytes += file.size;
    if (file.size > MAX_BUNDLE_FILE_BYTES) {
      throw new Error(\`\${label} file \${file.rel} exceeds 16 MiB cap (\${file.size} bytes)\`);
    }
  }
  if (totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
    throw new Error(\`\${label} exceeds 128 MiB total cap (\${totalBytes} bytes)\`);
  }
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const allowed = ALLOWED_FLAGS_BY_CMD[command];
  if (!allowed) {
    return { command, flags: {} };
  }
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      throw new Error(\`Unexpected positional argument: \${token}\`);
    }
    const key = token.slice(2);
    if (!allowed.has(key)) {
      throw new Error(\`Unknown flag --\${key} for command "\${command}"\`);
    }
    const value = rest[i + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(\`Missing value for --\${key}\`);
    }
    flags[key] = value;
    i++;
  }
  return { command, flags };
}

function stageAtomically(dstDir, copyFn) {
  mkdirSync(path.dirname(dstDir), { recursive: true });
  const tmpDir = mkdtempSync(path.join(path.dirname(dstDir), ".stage-tmp-"));
  try {
    copyFn(tmpDir);
    rmSync(dstDir, { recursive: true, force: true });
    renameSync(tmpDir, dstDir);
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

function runStage(flags) {
  if (!flags.worker && !flags.assets && !flags.migrations) {
    throw new Error("stage requires at least one of --worker, --assets, or --migrations");
  }

  // Validate ALL requested inputs before modifying deploy/takoform-edge-v1/artifacts/
  let workerPlan = null;
  if (flags.worker) {
    if (!existsSync(flags.worker)) {
      throw new Error(\`Worker source not found: \${flags.worker}\`);
    }
    const st = statSync(flags.worker);
    if (st.isDirectory()) {
      const files = walkFiles(flags.worker);
      validateFileListCaps(files, "WorkerBundle/1.0.0");
      workerPlan = { isDir: true, files };
    } else if (st.isFile()) {
      const files = [{ abs: flags.worker, rel: "index.mjs", size: st.size }];
      validateFileListCaps(files, "WorkerBundle/1.0.0");
      workerPlan = { isDir: false, files };
    } else {
      throw new Error(\`Worker source must be a file or directory: \${flags.worker}\`);
    }
  }

  let assetsFiles = null;
  if (flags.assets) {
    if (!existsSync(flags.assets) || !statSync(flags.assets).isDirectory()) {
      throw new Error(\`Assets directory not found: \${flags.assets}\`);
    }
    assetsFiles = walkFiles(flags.assets);
    validateFileListCaps(assetsFiles, "StaticAssetBundle/1.0.0");
  }

  let migrationFiles = null;
  if (flags.migrations) {
    if (!existsSync(flags.migrations) || !statSync(flags.migrations).isDirectory()) {
      throw new Error(\`Migrations directory not found: \${flags.migrations}\`);
    }
    migrationFiles = walkFiles(flags.migrations).filter(({ rel }) => rel.endsWith(".sql"));
    validateFileListCaps(migrationFiles, "SQLiteMigrationSet/1.0.0");
  }

  mkdirSync(ARTIFACT_ROOT, { recursive: true });

  if (workerPlan) {
    const dst = path.join(ARTIFACT_ROOT, "worker");
    stageAtomically(dst, (tmpDir) => {
      for (const { abs, rel } of workerPlan.files) {
        const target = path.join(tmpDir, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(abs, target);
      }
    });
    console.log(\`Staged \${workerPlan.files.length} worker file(s) -> \${dst}\`);
  }

  if (assetsFiles) {
    const dst = path.join(ARTIFACT_ROOT, "assets");
    stageAtomically(dst, (tmpDir) => {
      for (const { abs, rel } of assetsFiles) {
        const target = path.join(tmpDir, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(abs, target);
      }
    });
    console.log(\`Staged \${assetsFiles.length} static asset(s) -> \${dst}\`);
  }

  if (migrationFiles) {
    const dst = path.join(ARTIFACT_ROOT, "migrations");
    stageAtomically(dst, (tmpDir) => {
      for (const { abs, rel } of migrationFiles) {
        const target = path.join(tmpDir, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(abs, target);
      }
    });
    console.log(\`Staged \${migrationFiles.length} SQL migration(s) -> \${dst}\`);
  }
}

function assertRepoAndSha(flags) {
  const repo = flags.repo;
  const sha = flags.sha;
  if (!repo || !/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/u.test(repo)) {
    throw new Error("--repo must be in OWNER/REPO format");
  }
  if (!sha || !/^[0-9a-f]{40}$/u.test(sha)) {
    throw new Error("--sha must be a 40-character lowercase Git commit SHA");
  }
  return { repo, sha };
}

function rawUrl(repo, sha, repoRelativePath) {
  const encodedPath = repoRelativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return \`https://raw.githubusercontent.com/\${repo}/\${sha}/\${encodedPath}\`;
}

function runManifests(flags) {
  const { repo, sha } = assertRepoAndSha(flags);
  const entrypoint = flags.entrypoint ?? "index.mjs";

  const workerDir = path.join(ARTIFACT_ROOT, "worker");
  if (existsSync(workerDir)) {
    const rawFiles = walkFiles(workerDir);
    validateFileListCaps(rawFiles, "WorkerBundle/1.0.0");
    const files = rawFiles.map(({ abs, rel }) => ({
      path: rel,
      url: rawUrl(repo, sha, \`\${ARTIFACT_ROOT}/worker/\${rel}\`),
      sha256: sha256File(abs),
      mediaType: workerMediaTypeFor(abs),
    }));
    const entry = files.find((f) => f.path === entrypoint);
    if (!entry) {
      throw new Error(\`Worker entrypoint "\${entrypoint}" not found in \${workerDir}\`);
    }
    if (entry.mediaType !== "application/javascript+module") {
      throw new Error(
        \`Worker entrypoint "\${entrypoint}" must have mediaType application/javascript+module\`,
      );
    }
    const manifestPath = path.join(ARTIFACT_ROOT, "worker-manifest.json");
    writeFileSync(manifestPath, \`\${JSON.stringify({ entrypoint, files }, null, 2)}\\n\`);
    console.log(\`Wrote \${manifestPath} (sha256: \${sha256File(manifestPath)})\`);
  }

  const assetsDir = path.join(ARTIFACT_ROOT, "assets");
  if (existsSync(assetsDir)) {
    const rawFiles = walkFiles(assetsDir);
    validateFileListCaps(rawFiles, "StaticAssetBundle/1.0.0");
    const files = rawFiles.map(({ abs, rel }) => ({
      path: rel,
      url: rawUrl(repo, sha, \`\${ARTIFACT_ROOT}/assets/\${rel}\`),
      sha256: sha256File(abs),
      mediaType: staticMediaTypeFor(abs),
    }));
    const manifestPath = path.join(ARTIFACT_ROOT, "assets-manifest.json");
    writeFileSync(manifestPath, \`\${JSON.stringify({ files }, null, 2)}\\n\`);
    console.log(\`Wrote \${manifestPath} (sha256: \${sha256File(manifestPath)})\`);
  }

  const migrationsDir = path.join(ARTIFACT_ROOT, "migrations");
  if (existsSync(migrationsDir)) {
    const rawFiles = walkFiles(migrationsDir).filter(({ rel }) => rel.endsWith(".sql"));
    validateFileListCaps(rawFiles, "SQLiteMigrationSet/1.0.0");
    const files = rawFiles.map(({ abs, rel }) => ({
      path: \`migrations/\${rel}\`,
      url: rawUrl(repo, sha, \`\${ARTIFACT_ROOT}/migrations/\${rel}\`),
      sha256: sha256File(abs),
      mediaType: "application/sql",
    }));
    const manifestPath = path.join(ARTIFACT_ROOT, "schema-manifest.json");
    writeFileSync(manifestPath, \`\${JSON.stringify({ files }, null, 2)}\\n\`);
    console.log(\`Wrote \${manifestPath} (sha256: \${sha256File(manifestPath)})\`);
  }
}

/**
 * Replaces the string default strictly inside \`variable "<varName>" { ... }\`
 * using brace-balanced block bounds so unrelated variables are never touched.
 */
function replaceVariableDefault(hcl, varName, newValue) {
  const headerRe = new RegExp(\`\\\\bvariable\\\\s+"\${varName}"\\\\s*\\\\{\`, "gu");
  const matches = [...hcl.matchAll(headerRe)];
  if (matches.length !== 1) {
    throw new Error(
      \`Expected exactly 1 variable "\${varName}" block in variables.tf, found \${matches.length}\`,
    );
  }
  const openBraceIdx = matches[0].index + matches[0][0].length - 1;
  let depth = 0;
  let closeBraceIdx = -1;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIdx; i < hcl.length; i++) {
    const ch = hcl[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        closeBraceIdx = i;
        break;
      }
    }
  }
  if (closeBraceIdx === -1) {
    throw new Error(\`Unclosed variable "\${varName}" block in variables.tf\`);
  }

  const blockBody = hcl.slice(openBraceIdx + 1, closeBraceIdx);
  const defaultRe = /^([ \\t]*default[ \\t]*=[ \\t]*)"[^"]*"/gmu;
  const defaultMatches = [...blockBody.matchAll(defaultRe)];
  if (defaultMatches.length !== 1) {
    throw new Error(
      \`Expected exactly 1 string default attribute inside variable "\${varName}", found \${defaultMatches.length}\`,
    );
  }
  const updatedBody = blockBody.replace(defaultRe, \`$1"\${newValue}"\`);
  return hcl.slice(0, openBraceIdx + 1) + updatedBody + hcl.slice(closeBraceIdx);
}

function runPin(flags) {
  const { repo, sha } = assertRepoAndSha(flags);
  const varsPath = flags.variables ?? VARIABLES_FILE;
  let hcl = readFileSync(varsPath, "utf8");

  const entries = [
    ["worker-manifest.json", "worker_manifest_url", "worker_manifest_sha256"],
    ["assets-manifest.json", "assets_manifest_url", "assets_manifest_sha256"],
    ["schema-manifest.json", "schema_manifest_url", "schema_manifest_sha256"],
  ];

  let pinnedCount = 0;
  const logs = [];
  for (const [file, urlVar, shaVar] of entries) {
    const manifestPath = path.join(ARTIFACT_ROOT, file);
    if (!existsSync(manifestPath)) continue;
    const url = rawUrl(repo, sha, \`\${ARTIFACT_ROOT}/\${file}\`);
    const digest = sha256File(manifestPath);
    hcl = replaceVariableDefault(hcl, urlVar, url);
    hcl = replaceVariableDefault(hcl, shaVar, digest);
    logs.push(\`Pinned \${urlVar} -> \${url}\`);
    logs.push(\`Pinned \${shaVar} -> \${digest}\`);
    pinnedCount++;
  }

  if (pinnedCount === 0) {
    throw new Error(\`No *-manifest.json files found in \${ARTIFACT_ROOT}; run manifests first\`);
  }

  writeFileSync(varsPath, hcl);
  for (const line of logs) console.log(line);
  console.log(\`Updated \${varsPath}\`);
}

try {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "stage") runStage(flags);
  else if (command === "manifests") runManifests(flags);
  else if (command === "pin") runPin(flags);
  else {
    console.error("Usage: node scripts/build-and-pin.mjs <stage|manifests|pin> [options]");
    process.exit(1);
  }
} catch (error) {
  console.error(\`build-and-pin: \${error.message}\`);
  process.exit(1);
}
`;
}

// ============================================================================
// Template 1: static (0-script static-only WorkerVersion, handlers = [])
// ============================================================================

function buildStaticTemplate(appName, title, actionRef) {
  const takosumiJson = {
    apiVersion: "takosumi.com/v2.6",
    kind: "Repository",
    install: {
      modules: {
        "deploy/takoform-edge-v1": {
          inputs: [
            {
              name: "project_name",
              source: { kind: "capsule_name" },
              role: "service_name",
              type: "string",
              format: "subdomain",
              label: { en: "App name", ja: "アプリ名" },
              helper: {
                en: `Unique name for ${title} in your workspace.`,
                ja: `ワークスペース内で使う ${title} の名前です。`,
              },
              advanced: true,
            },
            {
              name: "assets_manifest_url",
              source: { kind: "module_default" },
              type: "string",
              format: "url",
              label: { en: "Static assets manifest URL", ja: "静的アセットマニフェストURL" },
              advanced: true,
            },
            {
              name: "assets_manifest_sha256",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "Static assets manifest SHA-256", ja: "静的アセットマニフェストSHA-256" },
              advanced: true,
            },
          ],
          interfaces: [
            {
              key: "launcher",
              name: `${appName}.launcher`,
              spec: {
                type: "interface.ui.surface",
                version: "1",
                document: {
                  launcher: true,
                  display: { title, icon: "/icon.svg" },
                },
                inputs: {
                  url: {
                    source: "output",
                    outputName: "launch_url",
                    outputType: "url",
                  },
                },
                access: { visibility: "workspace" },
              },
              bindingRequests: [
                {
                  key: "installer",
                  subject: { source: "installing_principal" },
                  permissions: ["ui.open"],
                  delivery: { type: "none" },
                },
              ],
            },
          ],
        },
      },
    },
  };

  const tcsJson = {
    schemaVersion: "tcs.repo/v1",
    id: appName,
    modulePath: "deploy/takoform-edge-v1",
    kind: "worker",
    surface: "service",
    provider: "edge",
    category: "productivity",
    tags: ["edge", "static", "spa"],
    suggestedName: appName,
    name: { en: title, ja: title },
    description: {
      en: `${title} — zero-script static Edge web application packaged for Takosumi Store.`,
      ja: `${title} — Takosumi Store 向けにパッケージ化されたスクリプト不要の静的 Edge Web アプリです。`,
    },
    badge: { en: "Edge", ja: "Edge完結" },
    iconUrl: "public/icon.svg",
  };

  const mainTf = `terraform {
  required_version = ">= 1.11.0"

  required_providers {
    edge = {
      source  = "registry.opentofu.org/takos-inc/edge"
      version = "~> 1.0"
    }
  }
}

provider "edge" {}

module "app" {
  source = "./modules/edge-static-app"

  project_name           = var.project_name
  assets_manifest_url    = var.assets_manifest_url
  assets_manifest_sha256 = var.assets_manifest_sha256
  not_found_handling     = "single_page_application"
}
`;

  const variablesTf = `variable "project_name" {
  description = "Unique resource-name prefix for this static app in the target Edge Space."
  type        = string
  default     = "${appName}"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,50}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-52 lowercase letters, numbers, or hyphens, starting with a letter and ending with a letter or number."
  }
}

# Run scripts/build-and-pin.mjs to replace these placeholders with your
# repository's immutable 40-hex commit SHA URL and manifest SHA-256 digest.
variable "assets_manifest_url" {
  description = "Public HTTPS URL of the immutable StaticAssetBundle/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  nullable    = false
}

variable "assets_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of assets-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}
`;

  const outputsTf = `output "launch_url" {
  description = "Primary HTTPS URL for launching this app from Takosumi."
  value       = module.app.launch_url
}

output "app_url" {
  description = "Canonical application origin without trailing slash."
  value       = module.app.app_url
}

output "worker_name" {
  description = "Portable Edge ModuleWorker name."
  value       = module.app.worker_name
}

output "edge_resource_ids" {
  description = "Host-issued Edge 1.0.0 Resource UIDs created for this installation."
  value       = module.app.edge_resource_ids
}
`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="/icon.svg">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <main class="card">
    <header class="header">
      <img src="/icon.svg" alt="${title} icon" width="48" height="48">
      <div>
        <h1>${title}</h1>
        <p class="subtitle">Zero-script static Edge app (<code>handlers = []</code>)</p>
      </div>
    </header>
    <section class="pad">
      <label for="notes">Local scratchpad (saved in your browser)</label>
      <textarea id="notes" rows="6" placeholder="Start typing..."></textarea>
      <div class="actions">
        <span id="status" class="status">Ready</span>
        <button id="clear" type="button">Clear</button>
      </div>
    </section>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>
`;

  const stylesCss = `:root {
  color-scheme: light dark;
  font-family: system-ui, -apple-system, sans-serif;
}

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 1.5rem;
  background: #0f172a;
  color: #f8fafc;
}

.card {
  width: min(38rem, 100%);
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 1rem;
  padding: 1.75rem;
}

.header {
  display: flex;
  align-items: center;
  gap: 1rem;
  margin-bottom: 1.5rem;
}

h1 {
  margin: 0;
  font-size: 1.5rem;
}

.subtitle {
  margin: 0.25rem 0 0;
  color: #94a3b8;
  font-size: 0.9rem;
}

.pad label {
  display: block;
  margin-bottom: 0.5rem;
  font-weight: 600;
}

textarea {
  width: 100%;
  box-sizing: border-box;
  border-radius: 0.5rem;
  border: 1px solid #475569;
  background: #0f172a;
  color: #f8fafc;
  padding: 0.75rem;
  font: inherit;
  resize: vertical;
}

.actions {
  margin-top: 0.75rem;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.status {
  color: #38bdf8;
  font-size: 0.875rem;
}

button {
  background: #334155;
  color: #f8fafc;
  border: 1px solid #475569;
  border-radius: 0.5rem;
  padding: 0.45rem 0.9rem;
  font: inherit;
  cursor: pointer;
}
`;

  const appJs = `const STORAGE_KEY = "${appName}:scratchpad";
const textarea = document.getElementById("notes");
const status = document.getElementById("status");
const clearBtn = document.getElementById("clear");

textarea.value = localStorage.getItem(STORAGE_KEY) ?? "";

textarea.addEventListener("input", () => {
  localStorage.setItem(STORAGE_KEY, textarea.value);
  status.textContent = \`Saved (\${textarea.value.length} chars)\`;
});

clearBtn.addEventListener("click", () => {
  textarea.value = "";
  localStorage.removeItem(STORAGE_KEY);
  status.textContent = "Cleared";
});
`;

  const readme = `# ${title}

Zero-script static Edge application using vendored \`deploy/takoform-edge-v1/modules/edge-static-app\` (\`handlers = []\`, 5 Edge resources, zero Worker scripts).

## Build & Pin (3 Immutable Commits)

\`\`\`sh
git init -b main

# 1. Stage static assets and commit the complete repository + staged payloads
node scripts/build-and-pin.mjs stage --assets public
git add -A
git commit -m "build: initial app and static assets"

# 2. Generate immutable assets-manifest.json pinned to Commit 1
node scripts/build-and-pin.mjs manifests --repo OWNER/${appName} --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/artifacts/assets-manifest.json
git commit -m "build: pin assets manifest"

# 3. Pin Commit 2's manifest URL & SHA-256 into variables.tf
node scripts/build-and-pin.mjs pin --repo OWNER/${appName} --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/variables.tf
git commit -m "release: pin manifest defaults"
\`\`\`

## Verify & Release

CI runs \`takos-inc/takoform-edge-modules/actions/verify-edge-app@${actionRef}\` (enforcing \`require-pinned: true\` on \`v*\` tags).

\`\`\`sh
git remote add origin https://github.com/OWNER/${appName}.git
git push -u origin main
git tag -a v0.1.0 -m "v0.1.0"
git push origin v0.1.0
\`\`\`
`;

  return {
    ".gitignore": renderGitignore(),
    ".github/workflows/ci.yml": renderCiWorkflow(actionRef),
    ".well-known/takosumi.json": `${JSON.stringify(takosumiJson, null, 2)}\n`,
    ".well-known/tcs.json": `${JSON.stringify(tcsJson, null, 2)}\n`,
    ...loadVendoredModuleFiles("edge-static-app"),
    "deploy/takoform-edge-v1/main.tf": mainTf,
    "deploy/takoform-edge-v1/variables.tf": variablesTf,
    "deploy/takoform-edge-v1/outputs.tf": outputsTf,
    "deploy/takoform-edge-v1/.terraform.lock.hcl": EDGE_PROVIDER_LOCKFILE,
    "public/index.html": indexHtml,
    "public/styles.css": stylesCss,
    "public/app.js": appJs,
    "public/icon.svg": renderSafeSvgIcon("static"),
    "scripts/build-and-pin.mjs": renderBuildAndPinScript(),
    "README.md": readme,
  };
}

// ============================================================================
// Template 2: worker (Pure-Edge Worker + static assets)
// ============================================================================

function buildWorkerTemplate(appName, title, actionRef) {
  const takosumiJson = {
    apiVersion: "takosumi.com/v2.6",
    kind: "Repository",
    install: {
      modules: {
        "deploy/takoform-edge-v1": {
          inputs: [
            {
              name: "project_name",
              source: { kind: "capsule_name" },
              role: "service_name",
              type: "string",
              format: "subdomain",
              label: { en: "App name", ja: "アプリ名" },
              helper: {
                en: `Unique name for ${title} in your workspace.`,
                ja: `ワークスペース内で使う ${title} の名前です。`,
              },
              advanced: true,
            },
            {
              name: "app_title",
              source: { kind: "user" },
              type: "string",
              required: false,
              label: { en: "App title", ja: "アプリタイトル" },
              helper: {
                en: "Display title shown in the app UI.",
                ja: "アプリの画面に表示されるタイトルです。",
              },
            },
            {
              name: "worker_manifest_url",
              source: { kind: "module_default" },
              type: "string",
              format: "url",
              label: { en: "Worker manifest URL", ja: "WorkerマニフェストURL" },
              advanced: true,
            },
            {
              name: "worker_manifest_sha256",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "Worker manifest SHA-256", ja: "WorkerマニフェストSHA-256" },
              advanced: true,
            },
            {
              name: "assets_manifest_url",
              source: { kind: "module_default" },
              type: "string",
              format: "url",
              label: { en: "Static assets manifest URL", ja: "静的アセットマニフェストURL" },
              advanced: true,
            },
            {
              name: "assets_manifest_sha256",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "Static assets manifest SHA-256", ja: "静的アセットマニフェストSHA-256" },
              advanced: true,
            },
          ],
          interfaces: [
            {
              key: "launcher",
              name: `${appName}.launcher`,
              spec: {
                type: "interface.ui.surface",
                version: "1",
                document: {
                  launcher: true,
                  display: { title, icon: "/icon.svg" },
                },
                inputs: {
                  url: {
                    source: "output",
                    outputName: "launch_url",
                    outputType: "url",
                  },
                },
                access: { visibility: "workspace" },
              },
              bindingRequests: [
                {
                  key: "installer",
                  subject: { source: "installing_principal" },
                  permissions: ["ui.open"],
                  delivery: { type: "none" },
                },
              ],
            },
          ],
        },
      },
    },
  };

  const tcsJson = {
    schemaVersion: "tcs.repo/v1",
    id: appName,
    modulePath: "deploy/takoform-edge-v1",
    kind: "worker",
    surface: "service",
    provider: "edge",
    category: "developer-tools",
    tags: ["edge", "worker", "api"],
    suggestedName: appName,
    name: { en: title, ja: title },
    description: {
      en: `${title} — pure-Edge ModuleWorker and static UI packaged for Takosumi Store.`,
      ja: `${title} — Takosumi Store 向けにパッケージ化された Pure-Edge Worker + 静的 UI アプリです。`,
    },
    badge: { en: "Edge", ja: "Edge完結" },
    iconUrl: "public/icon.svg",
  };

  const mainTf = `terraform {
  required_version = ">= 1.11.0"

  required_providers {
    edge = {
      source  = "registry.opentofu.org/takos-inc/edge"
      version = "~> 1.0"
    }
  }
}

provider "edge" {}

module "app" {
  source = "./modules/edge-worker-app"

  project_name           = var.project_name
  worker_manifest_url    = var.worker_manifest_url
  worker_manifest_sha256 = var.worker_manifest_sha256
  assets_manifest_url    = var.assets_manifest_url
  assets_manifest_sha256 = var.assets_manifest_sha256
  run_worker_first       = true
  not_found_handling     = "none"

  vars = {
    APP_TITLE = var.app_title
  }
}
`;

  const variablesTf = `variable "project_name" {
  description = "Unique resource-name prefix for this Worker app in the target Edge Space."
  type        = string
  default     = "${appName}"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,50}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-52 lowercase letters, numbers, or hyphens, starting with a letter and ending with a letter or number."
  }
}

variable "app_title" {
  description = "Display heading returned by the Worker API and shown in the UI."
  type        = string
  default     = "${title}"
  nullable    = false
}

# Run scripts/build-and-pin.mjs to replace these placeholders with your
# repository's immutable 40-hex commit SHA URLs and manifest SHA-256 digests.
variable "worker_manifest_url" {
  description = "Public HTTPS URL of the immutable WorkerBundle/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  nullable    = false
}

variable "worker_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of worker-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}

variable "assets_manifest_url" {
  description = "Public HTTPS URL of the immutable StaticAssetBundle/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  nullable    = false
}

variable "assets_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of assets-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}
`;

  const outputsTf = `output "launch_url" {
  description = "Primary HTTPS URL for launching this app from Takosumi."
  value       = module.app.launch_url
}

output "app_url" {
  description = "Canonical application origin without trailing slash."
  value       = module.app.app_url
}

output "worker_name" {
  description = "Portable Edge ModuleWorker name."
  value       = module.app.worker_name
}

output "edge_resource_ids" {
  description = "Host-issued Edge 1.0.0 Resource UIDs created for this installation."
  value       = module.app.edge_resource_ids
}
`;

  const workerMjs = `// Pure Web-Standard Edge Worker (Edge Forms 1.0.0: ModuleWorker + StaticAssetBundle).
// Keep this bundle free of node:* and bun:* imports so it runs on any Takoform v1 Host.
//
// Asset serving: With run_worker_first = true and not_found_handling = "none", returning
// HTTP 404 for GET/HEAD lets the Edge Host serve matching static assets (/, /styles.css,
// /app.js, /icon.svg) automatically while preserving JSON 404 responses for unknown /api/* routes.

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const title = env.APP_TITLE || "${title}";

    if (request.method === "GET" && url.pathname === "/healthz") {
      return json({ ok: true, app: title });
    }

    if (request.method === "GET" && url.pathname === "/api/info") {
      return json({
        app: title,
        runtime: "edge-1.0",
        now: new Date().toISOString(),
      });
    }

    if (request.method === "POST" && url.pathname === "/api/echo") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      const message = typeof body?.message === "string" ? body.message.trim() : "";
      if (!message || message.length > 1000) {
        return json({ error: "message must be 1..1000 characters" }, 400);
      }
      return json({
        echo: message,
        length: message.length,
        receivedAt: new Date().toISOString(),
      });
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "not_found" }, 404);
    }

    // Returning 404 allows the Edge Host to serve matching StaticAssetBundle files
    // (for GET/HEAD) per WorkerVersion/1.0.0 Host-managed asset lookup rules.
    return new Response("Not Found", { status: 404, headers: SECURITY_HEADERS });
  },
};
`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="/icon.svg">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <main class="card">
    <header class="header">
      <img src="/icon.svg" alt="${title} icon" width="48" height="48">
      <div>
        <h1 id="title">${title}</h1>
        <p id="meta" class="subtitle">Loading Worker status...</p>
      </div>
    </header>
    <form id="echo-form" class="row">
      <input id="message" name="message" placeholder="Send a message to /api/echo..." maxlength="1000" required>
      <button type="submit">Send</button>
    </form>
    <pre id="output" class="output"></pre>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>
`;

  const stylesCss = `body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 1.5rem;
  font-family: system-ui, -apple-system, sans-serif;
  background: #0f172a;
  color: #f8fafc;
}

.card {
  width: min(38rem, 100%);
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 1rem;
  padding: 1.75rem;
}

.header {
  display: flex;
  align-items: center;
  gap: 1rem;
  margin-bottom: 1.25rem;
}

h1 {
  margin: 0;
  font-size: 1.5rem;
}

.subtitle {
  margin: 0.25rem 0 0;
  color: #94a3b8;
  font-size: 0.9rem;
}

.row {
  display: flex;
  gap: 0.5rem;
}

input {
  flex: 1;
  padding: 0.55rem 0.75rem;
  border-radius: 0.5rem;
  border: 1px solid #475569;
  background: #0f172a;
  color: #f8fafc;
  font: inherit;
}

button {
  padding: 0.55rem 1rem;
  border-radius: 0.5rem;
  border: 1px solid #6366f1;
  background: #4f46e5;
  color: #fff;
  font: inherit;
  cursor: pointer;
}

.output {
  margin-top: 1rem;
  padding: 0.75rem;
  border-radius: 0.5rem;
  background: #0f172a;
  color: #a5b4fc;
  overflow-x: auto;
  min-height: 2.5rem;
}
`;

  const appJs = `const titleEl = document.getElementById("title");
const metaEl = document.getElementById("meta");
const form = document.getElementById("echo-form");
const input = document.getElementById("message");
const output = document.getElementById("output");

async function loadInfo() {
  const res = await fetch("/api/info");
  const data = await res.json();
  titleEl.textContent = data.app;
  metaEl.textContent = \`Edge runtime: \${data.runtime}\`;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = input.value.trim();
  if (!message) return;
  const res = await fetch("/api/echo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message }),
  });
  output.textContent = JSON.stringify(await res.json(), null, 2);
  input.value = "";
});

loadInfo();
`;

  const readme = `# ${title}

Pure-Edge \`ModuleWorker\` + \`StaticAssetBundle\` application using vendored \`deploy/takoform-edge-v1/modules/edge-worker-app\`.

## Build & Pin (3 Immutable Commits)

\`\`\`sh
git init -b main

# 1. Stage Worker and static assets, then commit the complete repository + staged payloads
# (If you add npm packages, bundle src/worker.mjs to dist/worker.mjs first and pass --worker dist/worker.mjs)
node scripts/build-and-pin.mjs stage --worker src/worker.mjs --assets public
git add -A
git commit -m "build: initial app, worker, and static assets"

# 2. Generate immutable manifests pinned to Commit 1
node scripts/build-and-pin.mjs manifests --repo OWNER/${appName} --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/artifacts/*-manifest.json
git commit -m "build: pin edge manifests"

# 3. Pin Commit 2's manifest URLs & SHA-256 into variables.tf
node scripts/build-and-pin.mjs pin --repo OWNER/${appName} --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/variables.tf
git commit -m "release: pin manifest defaults"
\`\`\`

## Verify & Release

CI runs \`takos-inc/takoform-edge-modules/actions/verify-edge-app@${actionRef}\` (enforcing \`require-pinned: true\` on \`v*\` tags).

\`\`\`sh
git remote add origin https://github.com/OWNER/${appName}.git
git push -u origin main
git tag -a v0.1.0 -m "v0.1.0"
git push origin v0.1.0
\`\`\`
`;

  return {
    ".gitignore": renderGitignore(),
    ".github/workflows/ci.yml": renderCiWorkflow(actionRef),
    ".well-known/takosumi.json": `${JSON.stringify(takosumiJson, null, 2)}\n`,
    ".well-known/tcs.json": `${JSON.stringify(tcsJson, null, 2)}\n`,
    ...loadVendoredModuleFiles("edge-worker-app"),
    "deploy/takoform-edge-v1/main.tf": mainTf,
    "deploy/takoform-edge-v1/variables.tf": variablesTf,
    "deploy/takoform-edge-v1/outputs.tf": outputsTf,
    "deploy/takoform-edge-v1/.terraform.lock.hcl": EDGE_PROVIDER_LOCKFILE,
    "src/worker.mjs": workerMjs,
    "public/index.html": indexHtml,
    "public/styles.css": stylesCss,
    "public/app.js": appJs,
    "public/icon.svg": renderSafeSvgIcon("worker"),
    "scripts/build-and-pin.mjs": renderBuildAndPinScript(),
    "README.md": readme,
  };
}

// ============================================================================
// Template 3: sqlite-mcp (Pure-Edge SQLite + Streamable-HTTP MCP 2025-11-25)
// ============================================================================

function buildSqliteMcpTemplate(appName, title, actionRef) {
  const takosumiJson = {
    apiVersion: "takosumi.com/v2.6",
    kind: "Repository",
    install: {
      modules: {
        "deploy/takoform-edge-v1": {
          inputs: [
            {
              name: "project_name",
              source: { kind: "capsule_name" },
              role: "service_name",
              type: "string",
              format: "subdomain",
              label: { en: "App name", ja: "アプリ名" },
              helper: {
                en: `Unique name for ${title} in your workspace.`,
                ja: `ワークスペース内で使う ${title} の名前です。`,
              },
              advanced: true,
            },
            {
              name: "app_title",
              source: { kind: "user" },
              type: "string",
              required: false,
              label: { en: "App title", ja: "アプリタイトル" },
              helper: {
                en: "Display title shown in the web UI and MCP server metadata.",
                ja: "Web UI と MCP サーバーに表示されるタイトルです。",
              },
            },
            {
              name: "worker_manifest_url",
              source: { kind: "module_default" },
              type: "string",
              format: "url",
              label: { en: "Worker manifest URL", ja: "WorkerマニフェストURL" },
              advanced: true,
            },
            {
              name: "worker_manifest_sha256",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "Worker manifest SHA-256", ja: "WorkerマニフェストSHA-256" },
              advanced: true,
            },
            {
              name: "schema_manifest_url",
              source: { kind: "module_default" },
              type: "string",
              format: "url",
              label: { en: "SQLite schema manifest URL", ja: "SQLiteスキーママニフェストURL" },
              advanced: true,
            },
            {
              name: "schema_manifest_sha256",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "SQLite schema manifest SHA-256", ja: "SQLiteスキーママニフェストSHA-256" },
              advanced: true,
            },
            {
              name: "assets_manifest_url",
              source: { kind: "module_default" },
              type: "string",
              format: "url",
              label: { en: "Static assets manifest URL", ja: "静的アセットマニフェストURL" },
              advanced: true,
            },
            {
              name: "assets_manifest_sha256",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "Static assets manifest SHA-256", ja: "静的アセットマニフェストSHA-256" },
              advanced: true,
            },
            {
              name: "app_workspace_id",
              source: { kind: "workspace_id" },
              type: "string",
              label: { en: "Workspace ID", ja: "ワークスペースID" },
            },
            {
              name: "app_capsule_id",
              source: { kind: "capsule_id" },
              type: "string",
              label: { en: "Capsule ID", ja: "カプセルID" },
            },
            {
              name: "oidc_issuer_url",
              source: { kind: "module_default" },
              type: "string",
              format: "url",
              label: { en: "Takosumi Accounts issuer", ja: "Takosumi Accounts 発行者" },
              advanced: true,
            },
            {
              name: "oidc_client_id",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "Takosumi Accounts client ID", ja: "Takosumi Accounts クライアントID" },
              advanced: true,
            },
            {
              name: "oidc_owner_sub",
              source: { kind: "module_default" },
              type: "string",
              label: { en: "Owner account subject", ja: "オーナーアカウントID" },
              advanced: true,
            },
          ],
          requires: [
            {
              kind: "identity.oidc",
              callbackPath: "/api/auth/callback",
              scopes: ["openid", "profile", "email"],
              originOutput: "launch_url",
              deliver: {
                variables: {
                  issuerUrl: "oidc_issuer_url",
                  clientId: "oidc_client_id",
                  ownerSubject: "oidc_owner_sub",
                },
              },
            },
          ],
          interfaces: [
            {
              key: "launcher",
              name: `${appName}.launcher`,
              spec: {
                type: "interface.ui.surface",
                version: "1",
                document: {
                  launcher: true,
                  display: { title, icon: "/icon.svg" },
                },
                inputs: {
                  url: {
                    source: "output",
                    outputName: "launch_url",
                    outputType: "url",
                  },
                },
                access: { visibility: "workspace" },
              },
              bindingRequests: [
                {
                  key: "installer",
                  subject: { source: "installing_principal" },
                  permissions: ["ui.open"],
                  delivery: { type: "none" },
                },
              ],
            },
            {
              key: "mcp",
              name: `${appName}.mcp`,
              spec: {
                type: "mcp.server",
                version: "2025-11-25",
                document: {
                  transport: "streamable-http",
                  display: { title },
                },
                inputs: {
                  endpoint: {
                    source: "output",
                    outputName: "mcp_url",
                    outputType: "url",
                  },
                },
                access: {
                  visibility: "workspace",
                  resourceUriInput: "endpoint",
                },
              },
              bindingRequests: [
                {
                  key: "installer",
                  subject: { source: "installing_principal" },
                  permissions: ["mcp.invoke"],
                  delivery: { type: "oauth2" },
                },
              ],
            },
          ],
        },
      },
    },
  };

  const tcsJson = {
    schemaVersion: "tcs.repo/v1",
    id: appName,
    modulePath: "deploy/takoform-edge-v1",
    kind: "worker",
    surface: "service",
    provider: "edge",
    category: "productivity",
    tags: ["edge", "sqlite", "mcp"],
    suggestedName: appName,
    name: { en: title, ja: title },
    description: {
      en: `${title} — full-stack Pure-Edge SQLite app with a Streamable-HTTP MCP (2025-11-25) server and static UI.`,
      ja: `${title} — SQLite と Streamable-HTTP MCP (2025-11-25) サーバー、静的 UI を備えた Pure-Edge フルスタックアプリです。`,
    },
    badge: { en: "Edge", ja: "Edge完結" },
    iconUrl: "public/icon.svg",
  };

  const mainTf = `terraform {
  required_version = ">= 1.11.0"

  required_providers {
    edge = {
      source  = "registry.opentofu.org/takos-inc/edge"
      version = "~> 1.0"
    }
  }
}

provider "edge" {}

module "app" {
  source = "./modules/edge-sqlite-app"

  project_name           = var.project_name
  worker_manifest_url    = var.worker_manifest_url
  worker_manifest_sha256 = var.worker_manifest_sha256
  schema_manifest_url    = var.schema_manifest_url
  schema_manifest_sha256 = var.schema_manifest_sha256
  assets_manifest_url    = var.assets_manifest_url
  assets_manifest_sha256 = var.assets_manifest_sha256
  run_worker_first       = true
  not_found_handling     = "none"

  vars = merge(
    { APP_TITLE = var.app_title },
    var.app_workspace_id != "" ? { APP_WORKSPACE_ID = var.app_workspace_id } : {},
    var.app_capsule_id != "" ? { APP_CAPSULE_ID = var.app_capsule_id } : {},
    var.oidc_issuer_url != "" ? { OIDC_ISSUER_URL = var.oidc_issuer_url } : {},
    var.oidc_client_id != "" ? { OIDC_CLIENT_ID = var.oidc_client_id } : {},
    var.oidc_owner_sub != "" ? { OIDC_OWNER_SUB = var.oidc_owner_sub } : {},
  )
}
`;

  const variablesTf = `variable "project_name" {
  description = "Unique resource-name prefix for this SQLite + MCP Edge app in the target Edge Space."
  type        = string
  default     = "${appName}"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,50}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-52 lowercase letters, numbers, or hyphens, starting with a letter and ending with a letter or number."
  }
}

variable "app_title" {
  description = "Display heading shown in the web UI and MCP server metadata."
  type        = string
  default     = "${title}"
  nullable    = false
}

# Run scripts/build-and-pin.mjs to replace these placeholders with your
# repository's immutable 40-hex commit SHA URLs and manifest SHA-256 digests.
variable "worker_manifest_url" {
  description = "Public HTTPS URL of the immutable WorkerBundle/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  nullable    = false
}

variable "worker_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of worker-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}

variable "schema_manifest_url" {
  description = "Public HTTPS URL of the immutable SQLiteMigrationSet/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/schema-manifest.json"
  nullable    = false
}

variable "schema_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of schema-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}

variable "assets_manifest_url" {
  description = "Public HTTPS URL of the immutable StaticAssetBundle/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  nullable    = false
}

variable "assets_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of assets-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}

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
  description = "Takosumi Accounts OIDC client ID delivered via identity.oidc."
  type        = string
  default     = ""
  nullable    = false
}

variable "oidc_owner_sub" {
  description = "Workspace owner pairwise subject delivered via identity.oidc."
  type        = string
  default     = ""
  nullable    = false
}
`;

  const outputsTf = `output "launch_url" {
  description = "Primary HTTPS URL for launching this app from Takosumi."
  value       = module.app.launch_url
}

output "app_url" {
  description = "Canonical application origin without trailing slash."
  value       = module.app.app_url
}

output "mcp_url" {
  description = "Streamable-HTTP MCP (2025-11-25) endpoint URL."
  value       = "\${module.app.app_url}/mcp"
}

output "worker_name" {
  description = "Portable Edge ModuleWorker name."
  value       = module.app.worker_name
}

output "edge_resource_ids" {
  description = "Host-issued Edge 1.0.0 Resource UIDs created for this installation."
  value       = module.app.edge_resource_ids
}
`;

  const migrationSql = `CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_items_created_at ON items (created_at DESC);
`;

  const workerMjs = `/**
 * Pure Web-Standard Edge Worker (Edge Forms 1.0.0: ModuleWorker + SQLiteDatabase + StaticAssetBundle)
 * with a fail-closed Streamable-HTTP MCP (2025-11-25) server at POST /mcp.
 *
 * Security defaults (fail-closed):
 * - Both /mcp and /api/items* require authentication and reject cross-origin requests
 *   (Origin / Sec-Fetch-Site) plus non-JSON POST payloads (Content-Type: application/json).
 * - In Takosumi workspaces, OIDC_ISSUER_URL, APP_WORKSPACE_ID, and APP_CAPSULE_ID are
 *   injected automatically to verify Takosumi Interface OAuth bearer tokens against
 *   \${OIDC_ISSUER_URL}/oauth/userinfo (and publish RFC 9728 metadata).
 * - You may also configure MCP_AUTH_TOKEN (via Write-Only private_inputs_wo) for static
 *   bearer-token authentication, or set DEV_ALLOW_UNAUTHENTICATED=true strictly on loopback
 *   (http://127.0.0.1 / http://localhost) during local development.
 * - For token caching and browser OIDC PKCE login, upgrade to @takos-inc/edge-kit
 *   (https://github.com/takos-inc/edge-kit) and bundle into a single ESM file before staging.
 * - Run takosumi-dev-server (https://github.com/takos-inc/takosumi-dev-server)
 *   locally on http://127.0.0.1:8792 to test OIDC login and MCP invocation tokens.
 */

const MCP_PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-11-25", "2025-06-18", "2025-03-26"]);
const SERVER_NAME = "${appName}";
const SERVER_VERSION = "0.1.0";
const REQUIRED_MCP_SCOPE = "mcp.invoke";

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

const MCP_TOOLS = [
  {
    name: "list_items",
    description: "List recent items stored in the Edge SQLite database.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: {
          type: "integer",
          description: "Maximum number of items to return (1..100).",
          minimum: 1,
          maximum: 100,
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_item",
    description: "Create a new item in the Edge SQLite database.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title"],
      properties: {
        title: {
          type: "string",
          description: "Short item title (1..200 characters).",
          minLength: 1,
          maxLength: 200,
        },
        notes: {
          type: "string",
          description: "Optional notes (0..2000 characters).",
          maxLength: 2000,
        },
      },
    },
  },
];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isLoopbackHttpUrl(raw) {
  if (typeof raw !== "string" || !raw) return false;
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

function getCanonicalOrigin(request, env) {
  if (typeof env.APP_URL === "string" && env.APP_URL.trim().length > 0) {
    try {
      return new URL(env.APP_URL.trim()).origin;
    } catch {
      return null;
    }
  }
  return new URL(request.url).origin;
}

function normalizeIssuerUrl(raw, allowLoopbackHttp) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  if (parsed.protocol !== "https:") {
    if (!(allowLoopbackHttp && isLoopbackHttpUrl(parsed.href))) {
      return null;
    }
  }
  return parsed.href.replace(/\\/+$/u, "");
}

function isAllowedOrigin(request, expectedOrigin) {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite.trim().toLowerCase() === "cross-site") {
    return false;
  }
  const originHeader = request.headers.get("origin");
  if (originHeader === null) {
    return true;
  }
  if (!expectedOrigin || originHeader.trim().toLowerCase() === "null") {
    return false;
  }
  try {
    return new URL(originHeader).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function hasJsonContentType(request) {
  const raw = request.headers.get("content-type");
  if (!raw) return false;
  const mediaType = raw.split(";", 1)[0].trim().toLowerCase();
  return mediaType === "application/json";
}

function parseBearerToken(request) {
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  const m = /^Bearer\\s+(\\S+)$/iu.exec(auth.trim());
  return m ? m[1] : null;
}

async function timingSafeEqualStrings(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

async function verifyInterfaceOAuthToken(
  token,
  { issuerUrl, expectedAudience, workspaceId, capsuleId },
) {
  let res;
  try {
    res = await fetch(\`\${issuerUrl}/oauth/userinfo\`, {
      method: "GET",
      headers: {
        authorization: \`Bearer \${token}\`,
        accept: "application/json",
      },
      redirect: "error",
    });
  } catch {
    return false;
  }
  if (!res.ok) return false;

  let claims;
  try {
    claims = await res.json();
  } catch {
    return false;
  }
  if (!isPlainObject(claims)) return false;
  if (claims.token_use !== "interface_oauth") return false;
  if (claims.workspace_id !== workspaceId || claims.capsule_id !== capsuleId) return false;

  const audMatch =
    (typeof claims.aud === "string" && claims.aud === expectedAudience) ||
    (Array.isArray(claims.aud) && claims.aud.includes(expectedAudience));
  if (!audMatch) return false;

  const scopeMatch =
    (typeof claims.scope === "string" &&
      claims.scope.split(/\\s+/u).includes(REQUIRED_MCP_SCOPE)) ||
    (Array.isArray(claims.scopes) && claims.scopes.includes(REQUIRED_MCP_SCOPE));
  return scopeMatch;
}

async function authorizeRequest(request, env, origin) {
  const isLoopback =
    isLoopbackHttpUrl(request.url) &&
    (!env.APP_URL || isLoopbackHttpUrl(env.APP_URL));
  const staticToken =
    typeof env.MCP_AUTH_TOKEN === "string" && env.MCP_AUTH_TOKEN.trim().length > 0
      ? env.MCP_AUTH_TOKEN.trim()
      : null;
  const issuerUrl = normalizeIssuerUrl(env.OIDC_ISSUER_URL, isLoopback);
  const workspaceId =
    typeof env.APP_WORKSPACE_ID === "string" ? env.APP_WORKSPACE_ID.trim() : "";
  const capsuleId =
    typeof env.APP_CAPSULE_ID === "string" ? env.APP_CAPSULE_ID.trim() : "";
  const hasInterfaceOAuth = Boolean(issuerUrl && workspaceId && capsuleId);
  const allowDevUnauth = env.DEV_ALLOW_UNAUTHENTICATED === "true" && isLoopback;

  if (!staticToken && !hasInterfaceOAuth) {
    if (allowDevUnauth) {
      return { ok: true };
    }
    return {
      ok: false,
      status: 503,
      error: "auth_not_configured",
      message:
        "Authentication is required. Configure Takosumi Interface OAuth (OIDC_ISSUER_URL, APP_WORKSPACE_ID, APP_CAPSULE_ID), set MCP_AUTH_TOKEN, or set DEV_ALLOW_UNAUTHENTICATED=true on loopback http://127.0.0.1 for local development.",
    };
  }

  const wwwAuthenticate =
    issuerUrl && origin
      ? \`Bearer resource_metadata="\${origin}/.well-known/oauth-protected-resource/mcp", scope="\${REQUIRED_MCP_SCOPE}"\`
      : \`Bearer realm="\${SERVER_NAME}"\`;

  const token = parseBearerToken(request);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "unauthorized",
      message: "Missing or malformed Authorization: Bearer token",
      wwwAuthenticate,
    };
  }

  if (staticToken && (await timingSafeEqualStrings(token, staticToken))) {
    return { ok: true };
  }

  if (
    hasInterfaceOAuth &&
    origin &&
    (await verifyInterfaceOAuthToken(token, {
      issuerUrl,
      expectedAudience: \`\${origin}/mcp\`,
      workspaceId,
      capsuleId,
    }))
  ) {
    return { ok: true };
  }

  return {
    ok: false,
    status: 401,
    error: "unauthorized",
    message: "Invalid or expired bearer token",
    wwwAuthenticate,
  };
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function mcpJson(payload, status = 200, version = MCP_PROTOCOL_VERSION, extraHeaders = {}) {
  return json(payload, status, { "mcp-protocol-version": version, ...extraHeaders });
}

function jsonRpcError(
  id,
  code,
  message,
  status = 200,
  version = MCP_PROTOCOL_VERSION,
  extraHeaders = {},
) {
  return mcpJson({ jsonrpc: "2.0", id, error: { code, message } }, status, version, extraHeaders);
}

function toolResult(id, payload, { isError = false, version = MCP_PROTOCOL_VERSION } = {}) {
  const result = {
    content: [
      {
        type: "text",
        text: typeof payload === "string" ? payload : JSON.stringify(payload),
      },
    ],
  };
  if (isError) result.isError = true;
  return mcpJson({ jsonrpc: "2.0", id, result }, 200, version);
}

function validateToolArgs(toolName, args) {
  if (!isPlainObject(args)) {
    return "arguments must be a JSON object";
  }
  if (toolName === "list_items") {
    for (const key of Object.keys(args)) {
      if (key !== "limit") return \`Unknown argument: \${key}\`;
    }
    if (
      args.limit !== undefined &&
      (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100)
    ) {
      return "limit must be an integer between 1 and 100";
    }
    return null;
  }
  if (toolName === "create_item") {
    for (const key of Object.keys(args)) {
      if (key !== "title" && key !== "notes") return \`Unknown argument: \${key}\`;
    }
    if (typeof args.title !== "string") {
      return "title must be a string";
    }
    const trimmedTitle = args.title.trim();
    if (trimmedTitle.length < 1 || trimmedTitle.length > 200) {
      return "title must be 1..200 characters";
    }
    if (args.notes !== undefined) {
      if (typeof args.notes !== "string") {
        return "notes must be a string";
      }
      if (args.notes.trim().length > 2000) {
        return "notes must be at most 2000 characters";
      }
    }
    return null;
  }
  return \`Unknown tool: \${toolName}\`;
}

async function listItems(db, limit = 50) {
  const { rows } = await db.query(
    "SELECT id, title, notes, created_at FROM items ORDER BY id DESC LIMIT ?1",
    [limit],
  );
  return rows;
}

async function createItem(db, title, notes = "") {
  const now = new Date().toISOString();
  const { rows } = await db.execute(
    "INSERT INTO items (title, notes, created_at) VALUES (?1, ?2, ?3) RETURNING id, title, notes, created_at",
    [title.trim(), notes.trim(), now],
  );
  return rows[0];
}

async function handleMcp(request, env, origin) {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { ...SECURITY_HEADERS, allow: "POST" },
    });
  }

  if (!isAllowedOrigin(request, origin)) {
    return jsonRpcError(null, -32600, "Forbidden Origin", 403);
  }

  const auth = await authorizeRequest(request, env, origin);
  if (!auth.ok) {
    const extraHeaders = auth.wwwAuthenticate ? { "www-authenticate": auth.wwwAuthenticate } : {};
    return jsonRpcError(
      null,
      -32600,
      auth.message,
      auth.status,
      MCP_PROTOCOL_VERSION,
      extraHeaders,
    );
  }

  const headerVersion = request.headers.get("mcp-protocol-version");
  if (headerVersion !== null && !SUPPORTED_PROTOCOL_VERSIONS.has(headerVersion)) {
    return jsonRpcError(
      null,
      -32600,
      \`Unsupported MCP-Protocol-Version header: \${headerVersion}\`,
      400,
    );
  }
  const responseVersion = headerVersion ?? MCP_PROTOCOL_VERSION;

  if (!hasJsonContentType(request)) {
    return jsonRpcError(
      null,
      -32600,
      "Content-Type must be application/json",
      415,
      responseVersion,
    );
  }

  let rpc;
  try {
    rpc = await request.json();
  } catch {
    return jsonRpcError(null, -32700, "Parse error", 400, responseVersion);
  }

  if (!isPlainObject(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
    return jsonRpcError(null, -32600, "Invalid Request", 400, responseVersion);
  }

  // JSON-RPC 2.0 notifications have no "id" member and must receive 202 Accepted with empty body.
  const hasId = Object.prototype.hasOwnProperty.call(rpc, "id");
  if (!hasId) {
    return new Response(null, {
      status: 202,
      headers: { ...SECURITY_HEADERS, "mcp-protocol-version": responseVersion },
    });
  }

  const id = rpc.id;
  if (typeof id !== "string" && typeof id !== "number") {
    return jsonRpcError(
      null,
      -32600,
      "Invalid Request: id must be a string or number",
      400,
      responseVersion,
    );
  }

  if (rpc.method === "initialize") {
    if (
      !isPlainObject(rpc.params) ||
      typeof rpc.params.protocolVersion !== "string" ||
      !isPlainObject(rpc.params.capabilities) ||
      !isPlainObject(rpc.params.clientInfo) ||
      typeof rpc.params.clientInfo.name !== "string" ||
      rpc.params.clientInfo.name.trim().length === 0
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: initialize requires protocolVersion, capabilities, and clientInfo.name",
        200,
        responseVersion,
      );
    }
    const negotiated = SUPPORTED_PROTOCOL_VERSIONS.has(rpc.params.protocolVersion)
      ? rpc.params.protocolVersion
      : MCP_PROTOCOL_VERSION;
    return mcpJson(
      {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      },
      200,
      negotiated,
    );
  }

  if (rpc.method === "ping") {
    return mcpJson({ jsonrpc: "2.0", id, result: {} }, 200, responseVersion);
  }

  if (rpc.method === "tools/list") {
    return mcpJson({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } }, 200, responseVersion);
  }

  if (rpc.method === "tools/call") {
    if (!isPlainObject(rpc.params) || typeof rpc.params.name !== "string") {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: expected { name, arguments }",
        200,
        responseVersion,
      );
    }
    const toolName = rpc.params.name;
    if (!MCP_TOOLS.some((t) => t.name === toolName)) {
      return jsonRpcError(id, -32601, \`Unknown tool: \${toolName}\`, 200, responseVersion);
    }

    const args = rpc.params.arguments === undefined ? {} : rpc.params.arguments;
    const validationErr = validateToolArgs(toolName, args);
    if (validationErr) {
      return jsonRpcError(id, -32602, \`Invalid params: \${validationErr}\`, 200, responseVersion);
    }

    try {
      if (toolName === "list_items") {
        const items = await listItems(env.DB, args.limit ?? 50);
        return toolResult(id, { items }, { version: responseVersion });
      }
      const item = await createItem(env.DB, args.title, args.notes ?? "");
      return toolResult(id, { item }, { version: responseVersion });
    } catch (err) {
      return toolResult(
        id,
        err instanceof Error ? err.message : "Database operation failed",
        { isError: true, version: responseVersion },
      );
    }
  }

  return jsonRpcError(id, -32601, \`Method not found: \${rpc.method}\`, 200, responseVersion);
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const origin = getCanonicalOrigin(request, env);
    const title = env.APP_TITLE || "${title}";

    if (request.method === "GET" && url.pathname === "/healthz") {
      return json({ ok: true, app: title, protocolVersion: MCP_PROTOCOL_VERSION });
    }

    // RFC 9728 OAuth 2.0 Protected Resource Metadata (origin-root + path-inserted)
    if (
      request.method === "GET" &&
      (url.pathname === "/.well-known/oauth-protected-resource" ||
        url.pathname === "/.well-known/oauth-protected-resource/mcp")
    ) {
      const isLoopback =
        isLoopbackHttpUrl(request.url) &&
        (!env.APP_URL || isLoopbackHttpUrl(env.APP_URL));
      const issuerUrl = normalizeIssuerUrl(env.OIDC_ISSUER_URL, isLoopback);
      if (!issuerUrl || !origin) {
        return json({ error: "oauth_not_configured" }, 404);
      }
      return json({
        resource: \`\${origin}/mcp\`,
        authorization_servers: [issuerUrl],
        scopes_supported: [REQUIRED_MCP_SCOPE],
        bearer_methods_supported: ["header"],
      });
    }

    if (url.pathname === "/mcp") {
      return handleMcp(request, env, origin);
    }

    if (url.pathname === "/api/items" || /^\\/api\\/items\\/([0-9]+)$/u.test(url.pathname)) {
      if (!isAllowedOrigin(request, origin)) {
        return json({ error: "forbidden_origin" }, 403);
      }

      const auth = await authorizeRequest(request, env, origin);
      if (!auth.ok) {
        const extraHeaders = auth.wwwAuthenticate
          ? { "www-authenticate": auth.wwwAuthenticate }
          : {};
        return json({ error: auth.error, message: auth.message }, auth.status, extraHeaders);
      }

      if (request.method === "GET" && url.pathname === "/api/items") {
        const items = await listItems(env.DB, 50);
        return json({ app: title, items });
      }

      if (request.method === "POST" && url.pathname === "/api/items") {
        if (!hasJsonContentType(request)) {
          return json({ error: "unsupported_media_type" }, 415);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ error: "invalid_json" }, 400);
        }
        const err = validateToolArgs("create_item", body);
        if (err) {
          return json({ error: err }, 400);
        }
        const item = await createItem(env.DB, body.title, body.notes ?? "");
        return json({ item }, 201);
      }

      const deleteMatch = /^\\/api\\/items\\/([0-9]+)$/u.exec(url.pathname);
      if (request.method === "DELETE" && deleteMatch) {
        const itemId = Number.parseInt(deleteMatch[1], 10);
        const { rows } = await env.DB.execute(
          "DELETE FROM items WHERE id = ?1 RETURNING id",
          [itemId],
        );
        if (rows.length === 0) {
          return json({ error: "not_found" }, 404);
        }
        return json({ deleted: true, id: rows[0].id });
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "not_found" }, 404);
    }

    // Returning 404 allows the Edge Host to serve matching StaticAssetBundle files
    // (for GET/HEAD) per WorkerVersion/1.0.0 Host-managed asset lookup rules.
    return new Response("Not Found", { status: 404, headers: SECURITY_HEADERS });
  },
};
`;

  const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <link rel="icon" type="image/svg+xml" href="/icon.svg">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <main class="card">
    <header class="header">
      <img src="/icon.svg" alt="${title} icon" width="48" height="48">
      <div>
        <h1 id="title">${title}</h1>
        <p class="subtitle">Pure-Edge SQLite + Streamable-HTTP MCP (<code>/mcp</code>)</p>
      </div>
    </header>
    <form id="item-form" class="stack">
      <input id="item-title" name="title" placeholder="Item title..." maxlength="200" required>
      <input id="item-notes" name="notes" placeholder="Optional notes..." maxlength="2000">
      <button type="submit">Add item</button>
    </form>
    <ul id="items" class="list"></ul>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>
`;

  const stylesCss = `body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 1.5rem;
  font-family: system-ui, -apple-system, sans-serif;
  background: #022c22;
  color: #ecfdf5;
}

.card {
  width: min(40rem, 100%);
  background: #064e3b;
  border: 1px solid #047857;
  border-radius: 1rem;
  padding: 1.75rem;
}

.header {
  display: flex;
  align-items: center;
  gap: 1rem;
  margin-bottom: 1.25rem;
}

h1 {
  margin: 0;
  font-size: 1.5rem;
}

.subtitle {
  margin: 0.25rem 0 0;
  color: #a7f3d0;
  font-size: 0.9rem;
}

.stack {
  display: grid;
  gap: 0.5rem;
  margin-bottom: 1.25rem;
}

input {
  padding: 0.55rem 0.75rem;
  border-radius: 0.5rem;
  border: 1px solid #059669;
  background: #022c22;
  color: #ecfdf5;
  font: inherit;
}

button {
  padding: 0.55rem 1rem;
  border-radius: 0.5rem;
  border: 1px solid #34d399;
  background: #10b981;
  color: #022c22;
  font-weight: 600;
  font: inherit;
  cursor: pointer;
}

.list {
  list-style: none;
  padding: 0;
  margin: 0;
}

.list li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  padding: 0.65rem 0;
  border-top: 1px solid #047857;
}

.item-notes {
  color: #a7f3d0;
  font-size: 0.85rem;
}
`;

  const appJs = `const titleEl = document.getElementById("title");
const form = document.getElementById("item-form");
const titleInput = document.getElementById("item-title");
const notesInput = document.getElementById("item-notes");
const listEl = document.getElementById("items");

async function loadItems() {
  const res = await fetch("/api/items");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const li = document.createElement("li");
    li.textContent =
      data.message || "Authentication required (configure OIDC/session auth or local dev mode).";
    listEl.replaceChildren(li);
    return;
  }
  if (data.app) titleEl.textContent = data.app;
  listEl.replaceChildren(
    ...(data.items ?? []).map((item) => {
      const li = document.createElement("li");
      const info = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = item.title;
      info.append(strong);
      if (item.notes) {
        const note = document.createElement("div");
        note.className = "item-notes";
        note.textContent = item.notes;
        info.append(note);
      }
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "Delete";
      del.addEventListener("click", async () => {
        await fetch(\`/api/items/\${item.id}\`, { method: "DELETE" });
        await loadItems();
      });
      li.append(info, del);
      return li;
    }),
  );
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = titleInput.value.trim();
  if (!title) return;
  await fetch("/api/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, notes: notesInput.value.trim() }),
  });
  titleInput.value = "";
  notesInput.value = "";
  await loadItems();
});

loadItems();
`;

  const readme = `# ${title}

Full-stack Pure-Edge **SQLite + Streamable-HTTP MCP (\`2025-11-25\`) + Static UI** app using vendored \`deploy/takoform-edge-v1/modules/edge-sqlite-app\`.

## Security & Local OIDC / MCP Testing

- **Fail-Closed by Default:** Both \`POST /mcp\` and \`/api/items*\` reject unauthenticated requests (\`503\` until auth is configured, \`401\` on missing/invalid bearer token), cross-origin browser requests (\`403\`), and non-JSON \`POST\` payloads (\`415\`).
- **Workspace Interface OAuth:** \`.well-known/takosumi.json\` and \`deploy/takoform-edge-v1/variables.tf\` declare \`app_workspace_id\`, \`app_capsule_id\`, and \`identity.oidc\` delivery (\`oidc_issuer_url\`, \`oidc_client_id\`, \`oidc_owner_sub\`). For cached verification and browser OIDC PKCE login, add [\`@takos-inc/edge-kit\`](https://github.com/takos-inc/edge-kit) and bundle external dependencies (e.g. \`bun build src/worker.mjs --target=browser --format=esm --outfile=dist/worker.mjs\`) before staging.
- **Local Control-Plane Simulator:** Run [\`takosumi-dev-server\`](https://github.com/takos-inc/takosumi-dev-server) locally (\`http://127.0.0.1:8792\`) to test OIDC Authorization Code + PKCE login and short-lived MCP invocation tokens without a live Takosumi Workspace (or set \`DEV_ALLOW_UNAUTHENTICATED=true\` strictly on loopback \`http://127.0.0.1\` during offline UI prototyping).

## Build & Pin (3 Immutable Commits)

\`\`\`sh
git init -b main

# 1. Stage Worker, static UI, and SQL migrations, then commit the complete repository
node scripts/build-and-pin.mjs stage --worker src/worker.mjs --assets public --migrations migrations
git add -A
git commit -m "build: initial app, worker, assets, and migrations"

# 2. Generate immutable manifests pinned to Commit 1
node scripts/build-and-pin.mjs manifests --repo OWNER/${appName} --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/artifacts/*-manifest.json
git commit -m "build: pin edge manifests"

# 3. Pin Commit 2's manifest URLs & SHA-256 into variables.tf
node scripts/build-and-pin.mjs pin --repo OWNER/${appName} --sha "$(git rev-parse HEAD)"
git add deploy/takoform-edge-v1/variables.tf
git commit -m "release: pin manifest defaults"
\`\`\`

## Verify & Release

CI runs \`takos-inc/takoform-edge-modules/actions/verify-edge-app@${actionRef}\` (enforcing \`require-pinned: true\` on \`v*\` tags).

\`\`\`sh
git remote add origin https://github.com/OWNER/${appName}.git
git push -u origin main
git tag -a v0.1.0 -m "v0.1.0"
git push origin v0.1.0
\`\`\`
`;

  return {
    ".gitignore": renderGitignore(),
    ".github/workflows/ci.yml": renderCiWorkflow(actionRef),
    ".well-known/takosumi.json": `${JSON.stringify(takosumiJson, null, 2)}\n`,
    ".well-known/tcs.json": `${JSON.stringify(tcsJson, null, 2)}\n`,
    ...loadVendoredModuleFiles("edge-sqlite-app"),
    "deploy/takoform-edge-v1/main.tf": mainTf,
    "deploy/takoform-edge-v1/variables.tf": variablesTf,
    "deploy/takoform-edge-v1/outputs.tf": outputsTf,
    "deploy/takoform-edge-v1/.terraform.lock.hcl": EDGE_PROVIDER_LOCKFILE,
    "migrations/0001_init.sql": migrationSql,
    "src/worker.mjs": workerMjs,
    "public/index.html": indexHtml,
    "public/styles.css": stylesCss,
    "public/app.js": appJs,
    "public/icon.svg": renderSafeSvgIcon("sqlite-mcp"),
    "scripts/build-and-pin.mjs": renderBuildAndPinScript(),
    "README.md": readme,
  };
}

// ============================================================================
// Scaffold Engine & CLI Entrypoint
// ============================================================================

export function scaffoldApp({
  appName,
  template,
  outDir,
  actionRef = DEFAULT_ACTION_REF,
  force = false,
}) {
  if (typeof appName !== "string" || !APP_NAME_RE.test(appName)) {
    throw new Error(
      `Invalid app name "${appName}". Must match ${APP_NAME_RE} (3-52 lowercase ASCII letters, digits, or hyphens, starting with a letter and ending with a letter or digit).`,
    );
  }
  if (!VALID_TEMPLATES.includes(template)) {
    throw new Error(
      `Invalid template "${template}". Choose one of: ${VALID_TEMPLATES.join(", ")}.`,
    );
  }
  if (typeof actionRef !== "string" || !/^[A-Za-z0-9._/-]+$/u.test(actionRef)) {
    throw new Error(`Invalid --action-ref "${actionRef}".`);
  }

  const targetDir = path.resolve(outDir ?? path.join(process.cwd(), appName));
  if (existsSync(targetDir)) {
    if (!statSync(targetDir).isDirectory()) {
      throw new Error(`Target path exists and is not a directory: ${targetDir}`);
    }
    if (!force && readdirSync(targetDir).length > 0) {
      throw new Error(
        `Target directory is not empty: ${targetDir} (pass --force to overwrite)`,
      );
    }
  }

  const title = toDisplayTitle(appName);
  let files;
  if (template === "static") {
    files = buildStaticTemplate(appName, title, actionRef);
  } else if (template === "worker") {
    files = buildWorkerTemplate(appName, title, actionRef);
  } else {
    files = buildSqliteMcpTemplate(appName, title, actionRef);
  }

  mkdirSync(targetDir, { recursive: true });
  const writtenFiles = [];
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(targetDir, relPath);
    mkdirSync(path.dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
    if (relPath === "scripts/build-and-pin.mjs") {
      chmodSync(absPath, 0o755);
    }
    writtenFiles.push(relPath);
  }

  return {
    appName,
    template,
    targetDir,
    files: writtenFiles.sort(),
  };
}

function parseCliArgs(argv) {
  const opts = {
    appName: null,
    template: null,
    dir: null,
    actionRef: DEFAULT_ACTION_REF,
    force: false,
    help: false,
  };

  let stopFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!stopFlags && arg === "--") {
      stopFlags = true;
      continue;
    }
    if (!stopFlags && (arg === "-h" || arg === "--help")) {
      opts.help = true;
    } else if (!stopFlags && arg === "--force") {
      opts.force = true;
    } else if (!stopFlags && (arg === "--template" || arg === "-t")) {
      const val = argv[++i];
      if (!val || val.startsWith("-")) throw new Error(`Missing value for ${arg}`);
      opts.template = val;
    } else if (!stopFlags && arg.startsWith("--template=")) {
      opts.template = arg.slice("--template=".length);
    } else if (!stopFlags && arg === "--dir") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) throw new Error("Missing value for --dir");
      opts.dir = val;
    } else if (!stopFlags && arg.startsWith("--dir=")) {
      opts.dir = arg.slice("--dir=".length);
    } else if (!stopFlags && (arg === "--action-ref" || arg === "--module-ref")) {
      const val = argv[++i];
      if (!val || val.startsWith("-")) throw new Error(`Missing value for ${arg}`);
      opts.actionRef = val;
    } else if (!stopFlags && arg.startsWith("--action-ref=")) {
      opts.actionRef = arg.slice("--action-ref=".length);
    } else if (!stopFlags && arg.startsWith("--module-ref=")) {
      opts.actionRef = arg.slice("--module-ref=".length);
    } else if (!stopFlags && arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (opts.appName === null) {
      opts.appName = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  return opts;
}

function printUsage() {
  console.log(`Usage: create-takosumi-app <app-name> --template <static|worker|sqlite-mcp> [options]

Scaffold a ready-to-deploy Takosumi / Takoform Edge 1.0.0 application repository
with vendored local OpenTofu modules compatible with Takosumi discovery.

Arguments:
  <app-name>                 App slug matching ^[a-z][a-z0-9-]{1,50}[a-z0-9]$

Options:
  -t, --template <name>      Required template: static, worker, or sqlite-mcp
  --dir <out>                Output directory (default: ./<app-name>)
  --action-ref <ref>         verify-edge-app GitHub Action ref (default: ${DEFAULT_ACTION_REF})
  --force                    Allow writing into a non-empty target directory
  -h, --help                 Show this help message`);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isMainModule()) {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`create-takosumi-app: ${err.message}`);
    process.exitCode = 2;
  }

  if (opts) {
    if (opts.help) {
      printUsage();
    } else if (!opts.appName) {
      console.error("create-takosumi-app: missing required <app-name> argument");
      printUsage();
      process.exitCode = 2;
    } else if (!opts.template) {
      console.error(
        `create-takosumi-app: missing required --template (${VALID_TEMPLATES.join("|")})`,
      );
      printUsage();
      process.exitCode = 2;
    } else {
      try {
        const result = scaffoldApp({
          appName: opts.appName,
          template: opts.template,
          outDir: opts.dir ?? undefined,
          actionRef: opts.actionRef,
          force: opts.force,
        });
        console.log(
          `Created Takosumi Edge app "${result.appName}" (${result.template}) in ${result.targetDir}`,
        );
        console.log(`Generated ${result.files.length} files (including vendored local OpenTofu module).`);
        console.log("");
        console.log("Next steps:");
        console.log(`  cd ${result.targetDir}`);
        console.log("  git init -b main");
        if (result.template === "static") {
          console.log("  node scripts/build-and-pin.mjs stage --assets public");
        } else if (result.template === "worker") {
          console.log("  node scripts/build-and-pin.mjs stage --worker src/worker.mjs --assets public");
        } else {
          console.log(
            "  node scripts/build-and-pin.mjs stage --worker src/worker.mjs --assets public --migrations migrations",
          );
        }
        console.log('  git add -A && git commit -m "build: initial app and edge artifacts"');
        console.log("  # Then run: manifests -> Commit 2 -> pin -> Commit 3 -> push -> tag v0.1.0");
      } catch (err) {
        console.error(`create-takosumi-app: ${err.message}`);
        process.exitCode = 1;
      }
    }
  }
}
