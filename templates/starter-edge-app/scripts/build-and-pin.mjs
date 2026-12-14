#!/usr/bin/env node
/**
 * Build and 3-commit immutable SHA pin helper for Takosumi Edge 1.0.0 apps.
 *
 * Usage:
 *   1) Stage built payload files (worker bundle, static assets, SQL migrations):
 *      node scripts/build-and-pin.mjs stage --worker src/worker.mjs --migrations migrations
 *      git add deploy/takoform-edge-v1/artifacts && git commit -m "build: stage edge artifacts"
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
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const ARTIFACT_ROOT = "deploy/takoform-edge-v1/artifacts";
const VARIABLES_FILE = "deploy/takoform-edge-v1/variables.tf";
const MAX_STATIC_ASSET_FILES = 512;

const MEDIA_TYPES = new Map([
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

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function mediaTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MEDIA_TYPES.get(ext) ?? "application/octet-stream";
}

function walkFiles(dir, prefix = "") {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const abs = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push({ abs, rel });
    }
  }
  return out;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const value = rest[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for --${key}`);
      }
      flags[key] = value;
      i++;
    }
  }
  return { command, flags };
}

function copyTree(srcDir, dstDir) {
  rmSync(dstDir, { recursive: true, force: true });
  mkdirSync(dstDir, { recursive: true });
  for (const { abs, rel } of walkFiles(srcDir)) {
    const target = path.join(dstDir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(abs, target);
  }
}

function runStage(flags) {
  mkdirSync(ARTIFACT_ROOT, { recursive: true });
  if (flags.worker) {
    const dst = path.join(ARTIFACT_ROOT, "worker");
    rmSync(dst, { recursive: true, force: true });
    mkdirSync(dst, { recursive: true });
    if (statSync(flags.worker).isDirectory()) {
      copyTree(flags.worker, dst);
    } else {
      copyFileSync(flags.worker, path.join(dst, "index.mjs"));
    }
    console.log(`Staged worker payload -> ${dst}`);
  }
  if (flags.assets) {
    const files = walkFiles(flags.assets);
    if (files.length === 0) {
      throw new Error(`Assets directory is empty: ${flags.assets}`);
    }
    if (files.length > MAX_STATIC_ASSET_FILES) {
      throw new Error(
        `StaticAssetBundle/1.0.0 allows at most ${MAX_STATIC_ASSET_FILES} files; found ${files.length}`,
      );
    }
    const dst = path.join(ARTIFACT_ROOT, "assets");
    copyTree(flags.assets, dst);
    console.log(`Staged ${files.length} static asset(s) -> ${dst}`);
  }
  if (flags.migrations) {
    const dst = path.join(ARTIFACT_ROOT, "migrations");
    copyTree(flags.migrations, dst);
    const sqlFiles = walkFiles(dst).filter(({ rel }) => rel.endsWith(".sql"));
    if (sqlFiles.length === 0) {
      throw new Error(`No .sql files found in ${flags.migrations}`);
    }
    console.log(`Staged ${sqlFiles.length} SQL migration(s) -> ${dst}`);
  }
}

function assertRepoAndSha(flags) {
  const repo = flags.repo;
  const sha = flags.sha;
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repo)) {
    throw new Error("--repo must be in OWNER/REPO format");
  }
  if (!sha || !/^[0-9a-f]{40}$/u.test(sha)) {
    throw new Error("--sha must be a 40-character lowercase Git commit SHA");
  }
  return { repo, sha };
}

function workerMediaTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".mjs" || ext === ".js") return "application/javascript+module";
  if (ext === ".wasm") return "application/wasm";
  if (ext === ".txt") return "text/plain";
  return "application/octet-stream";
}

function rawUrl(repo, sha, repoRelativePath) {
  const encodedPath = repoRelativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `https://raw.githubusercontent.com/${repo}/${sha}/${encodedPath}`;
}

function runManifests(flags) {
  const { repo, sha } = assertRepoAndSha(flags);
  const entrypoint = flags.entrypoint ?? "index.mjs";

  const workerDir = path.join(ARTIFACT_ROOT, "worker");
  if (existsSync(workerDir)) {
    const files = walkFiles(workerDir).map(({ abs, rel }) => ({
      path: rel,
      url: rawUrl(repo, sha, `${ARTIFACT_ROOT}/worker/${rel}`),
      sha256: sha256File(abs),
      mediaType: workerMediaTypeFor(abs),
    }));
    if (!files.some((f) => f.path === entrypoint)) {
      throw new Error(`Worker entrypoint "${entrypoint}" not found in ${workerDir}`);
    }
    const manifestPath = path.join(ARTIFACT_ROOT, "worker-manifest.json");
    writeFileSync(
      manifestPath,
      `${JSON.stringify({ entrypoint, files }, null, 2)}\n`,
    );
    console.log(`Wrote ${manifestPath} (sha256: ${sha256File(manifestPath)})`);
  }

  const assetsDir = path.join(ARTIFACT_ROOT, "assets");
  if (existsSync(assetsDir)) {
    const files = walkFiles(assetsDir).map(({ abs, rel }) => ({
      path: rel,
      url: rawUrl(repo, sha, `${ARTIFACT_ROOT}/assets/${rel}`),
      sha256: sha256File(abs),
      mediaType: mediaTypeFor(abs),
    }));
    if (files.length > MAX_STATIC_ASSET_FILES) {
      throw new Error(
        `StaticAssetBundle/1.0.0 allows at most ${MAX_STATIC_ASSET_FILES} files; found ${files.length}`,
      );
    }
    const manifestPath = path.join(ARTIFACT_ROOT, "assets-manifest.json");
    writeFileSync(manifestPath, `${JSON.stringify({ files }, null, 2)}\n`);
    console.log(`Wrote ${manifestPath} (sha256: ${sha256File(manifestPath)})`);
  }

  const migrationsDir = path.join(ARTIFACT_ROOT, "migrations");
  if (existsSync(migrationsDir)) {
    const files = walkFiles(migrationsDir)
      .filter(({ rel }) => rel.endsWith(".sql"))
      .map(({ abs, rel }) => ({
        path: `migrations/${rel}`,
        url: rawUrl(repo, sha, `${ARTIFACT_ROOT}/migrations/${rel}`),
        sha256: sha256File(abs),
        mediaType: "application/sql",
      }));
    const manifestPath = path.join(ARTIFACT_ROOT, "schema-manifest.json");
    writeFileSync(manifestPath, `${JSON.stringify({ files }, null, 2)}\n`);
    console.log(`Wrote ${manifestPath} (sha256: ${sha256File(manifestPath)})`);
  }
}

function replaceVariableDefault(hcl, varName, newValue) {
  const pattern = new RegExp(
    `(variable\\s+"${varName}"\\s*\\{[\\s\\S]*?\\bdefault\\s*=\\s*)"[^"]*"`,
    "u",
  );
  if (!pattern.test(hcl)) {
    return hcl;
  }
  return hcl.replace(pattern, `$1"${newValue}"`);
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

  for (const [file, urlVar, shaVar] of entries) {
    const manifestPath = path.join(ARTIFACT_ROOT, file);
    if (!existsSync(manifestPath)) continue;
    const url = rawUrl(repo, sha, `${ARTIFACT_ROOT}/${file}`);
    const digest = sha256File(manifestPath);
    hcl = replaceVariableDefault(hcl, urlVar, url);
    hcl = replaceVariableDefault(hcl, shaVar, digest);
    console.log(`Pinned ${urlVar} -> ${url}`);
    console.log(`Pinned ${shaVar} -> ${digest}`);
  }

  writeFileSync(varsPath, hcl);
  console.log(`Updated ${varsPath}`);
}

try {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "stage") runStage(flags);
  else if (command === "manifests") runManifests(flags);
  else if (command === "pin") runPin(flags);
  else {
    console.error(
      "Usage: node scripts/build-and-pin.mjs <stage|manifests|pin> [options]",
    );
    process.exit(1);
  }
} catch (error) {
  console.error(`build-and-pin: ${error.message}`);
  process.exit(1);
}
