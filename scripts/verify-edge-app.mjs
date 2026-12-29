#!/usr/bin/env node
/**
 * Zero-dependency Takosumi / Takoform Edge 1.0.0 application repository verifier.
 *
 * Runs cleanly on Node.js 22+ and Bun with zero external dependencies.
 *
 * Usage:
 *   node scripts/verify-edge-app.mjs [dir] [options]
 *
 * Options:
 *   --dir <path>           Target repository directory (default: current directory)
 *   --module-path <path>   OpenTofu module path relative to repo root ("." for repo root)
 *                          (default: modulePath in .well-known/tcs.json or deploy/takoform-edge-v1)
 *   --run-tofu-validate    Run `tofu fmt -check -recursive`, `tofu init -backend=false -lockfile=readonly`, and `tofu validate`
 *   --allow-local          Allow non-pinned / local URLs and unpinned defaults during pre-pin dev
 *   --allow-unpinned       Alias for --allow-local
 *   --require-pinned       Release mode: require all declared *_manifest_url/*_manifest_sha256 defaults and manifests to exist and be pinned
 *   --json                 Emit machine-readable JSON summary to stdout
 *   -h, --help             Show this help message
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_ICON_BYTES = 512 * 1024;
export const MAX_BUNDLE_FILES = 512;
export const MAX_BUNDLE_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_BUNDLE_TOTAL_BYTES = 128 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 1024 * 1024;
export const MAX_MANIFEST_PATH_UTF8_BYTES = 1024;
export const MAX_MANIFEST_URL_CHARS = 8192;

// Backwards-compatible aliases
export const MAX_STATIC_ASSET_FILES = MAX_BUNDLE_FILES;
export const MAX_STATIC_ASSET_FILE_BYTES = MAX_BUNDLE_FILE_BYTES;
export const MAX_STATIC_ASSET_TOTAL_BYTES = MAX_BUNDLE_TOTAL_BYTES;

export const ROTATABLE_EDGE_RESOURCES = new Set([
  "edge_worker_bundle",
  "edge_static_asset_bundle",
  "edge_worker_version",
  "edge_sqlite_migration_set",
  "edge_sqlite_migration_application",
]);

export const VOLATILE_HCL_FUNCTIONS = new Set([
  "timestamp",
  "uuid",
  "plantimestamp",
]);

const WORKER_BUNDLE_MEDIA_TYPES = new Set([
  "application/javascript+module",
  "text/plain",
  "application/octet-stream",
  "application/wasm",
]);

const PARAMETERLESS_MEDIA_TYPE_RE =
  /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u;
const RAW_GITHUB_PINNED_URL_RE =
  /^https:\/\/raw\.githubusercontent\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/([0-9a-f]{40})\/([!-~]+)$/u;
const ALL_ZERO_SHA40 = "0".repeat(40);
const APP_ID_RE = /^[a-z][a-z0-9-]{1,62}[a-z0-9]$/u;
const WORKER_SCRIPT_EXTS = new Set([".js", ".mjs", ".cjs"]);

const ALLOWED_OPENTOFU_PROVIDER = "registry.opentofu.org/takos-inc/edge";
const ALLOWED_OPENTOFU_PROVIDER_SHORTHAND = "takos-inc/edge";
const ALLOWED_OFFICIAL_REMOTE_MODULE_RE =
  /^git::https:\/\/github\.com\/takos-inc\/takoform-edge-modules\.git\/\/modules\/(?:edge-static-app|edge-worker-app|edge-sqlite-app)\?ref=(?:v[0-9]+\.[0-9]+\.[0-9]+|[0-9a-f]{40})$/u;

const SAFE_SVG_ELEMENTS = new Set([
  "svg",
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "defs",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "title",
  "desc",
]);

const SAFE_SVG_ATTRS = new Set([
  "id",
  "version",
  "viewBox",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "preserveAspectRatio",
  "role",
  "aria-label",
  "aria-hidden",
  "focusable",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "fx",
  "fy",
  "fr",
  "clipPathUnits",
  "maskUnits",
  "maskContentUnits",
  "clip-path",
  "clip-rule",
  "mask",
  "mask-type",
  "transform",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "opacity",
  "color",
  "display",
  "visibility",
  "shape-rendering",
  "paint-order",
  "vector-effect",
  "overflow",
]);

const SAFE_SVG_URL_ATTRS = new Set(["fill", "stroke", "clip-path", "mask"]);
const SAFE_SVG_TEXT_CONTAINERS = new Set(["title", "desc"]);
const MAX_SVG_DEPTH = 64;

const TAKOSUMI_VALID_INPUT_SOURCE_KINDS = new Set([
  "user",
  "capsule_name",
  "capsule_id",
  "workspace_id",
  "module_default",
  "platform",
  "secret",
]);

const TAKOSUMI_VALID_INPUT_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "list",
  "map",
  "object",
]);

const ICON_MEDIA_TYPE_BY_EXT = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".svg", "image/svg+xml"],
]);

const MANIFEST_BINDINGS = [
  {
    manifestName: "worker-manifest.json",
    subdir: "worker",
    urlVar: "worker_manifest_url",
    shaVar: "worker_manifest_sha256",
  },
  {
    manifestName: "assets-manifest.json",
    subdir: "assets",
    urlVar: "assets_manifest_url",
    shaVar: "assets_manifest_sha256",
  },
  {
    manifestName: "schema-manifest.json",
    subdir: "migrations",
    urlVar: "schema_manifest_url",
    shaVar: "schema_manifest_sha256",
  },
];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function startsWithBytes(bytes, prefix) {
  return (
    bytes.length >= prefix.length &&
    prefix.every((value, index) => bytes[index] === value)
  );
}

function hasUtf8Bom(bytes) {
  return startsWithBytes(bytes, [0xef, 0xbb, 0xbf]);
}

function isValidStrictUtf8NoBom(bytes) {
  if (hasUtf8Bom(bytes)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function asciiSlice(bytes, start, end) {
  return String.fromCharCode(...bytes.slice(start, end));
}

function isXmlWhitespace(ch) {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function isValidXmlCodePoint(cp) {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

function decodeXmlEntities(raw) {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch !== "&") {
      out += ch;
      i++;
      continue;
    }
    const semi = raw.indexOf(";", i + 1);
    if (semi === -1) return null;
    const entity = raw.slice(i + 1, semi);
    if (entity === "amp") out += "&";
    else if (entity === "lt") out += "<";
    else if (entity === "gt") out += ">";
    else if (entity === "quot") out += '"';
    else if (entity === "apos") out += "'";
    else if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const hex = entity.slice(2);
      if (!/^[0-9A-Fa-f]{1,7}$/u.test(hex)) return null;
      const cp = Number.parseInt(hex, 16);
      if (!isValidXmlCodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else if (entity.startsWith("#")) {
      const dec = entity.slice(1);
      if (!/^[0-9]{1,8}$/u.test(dec)) return null;
      const cp = Number.parseInt(dec, 10);
      if (!isValidXmlCodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else {
      return null;
    }
    i = semi + 1;
  }
  return out;
}

function isSafeSvgAttrValue(attrName, rawValue) {
  const decoded = decodeXmlEntities(rawValue);
  if (decoded === null) return false;
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(decoded)) {
    return false;
  }
  if (attrName === "xmlns") {
    return decoded === "http://www.w3.org/2000/svg";
  }
  if (attrName === "version") {
    return decoded === "1.0" || decoded === "1.1" || decoded === "2.0";
  }
  // CSS escapes and comments can change the function name after this check.
  // Presentation attributes do not need either; keep descriptive aria-labels intact.
  if (attrName !== "aria-label" && /\\|\/\*/u.test(decoded)) return false;
  if (/(?:javascript|vbscript|data)\s*:|expression\s*\(|@import/iu.test(decoded)) {
    return false;
  }
  if (
    /(?:^|[^A-Za-z-])(?:-[A-Za-z]+-)?(?:image-set|image|cross-fade|src|element)\s*\(/iu.test(
      decoded,
    )
  ) {
    return false;
  }
  if (/url\s*\(/iu.test(decoded)) {
    if (!SAFE_SVG_URL_ATTRS.has(attrName)) return false;
    return /^\s*url\(\s*#[A-Za-z_][A-Za-z0-9_.-]*\s*\)(?:\s+(?:none|#[0-9A-Fa-f]{3,8}|[A-Za-z]+))?\s*$/u.test(
      decoded,
    );
  }
  return true;
}

/**
 * Strict zero-dependency XML tokenizer and static allowlist SVG validator.
 * Rejects DOCTYPE/ENTITY/CDATA, non-<?xml?> processing instructions, XML namespace
 * prefixes (`xmlns:*`, `s:script`, `x:href`, etc.), SMIL/script/active elements,
 * event handlers, style attributes, and external `url(...)` references.
 */
export function safeSvg(bytes) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  const normalized = text.replace(/^\uFEFF/u, "");
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(normalized)) {
    return false;
  }

  const len = normalized.length;
  let i = 0;
  while (i < len && isXmlWhitespace(normalized[i])) i++;

  // Allow at most one leading <?xml ...?> declaration with safe pseudo-attributes
  if (normalized.startsWith("<?xml", i) && i + 5 < len && isXmlWhitespace(normalized[i + 5])) {
    const declEnd = normalized.indexOf("?>", i + 5);
    if (declEnd === -1) return false;
    const declBody = normalized.slice(i + 5, declEnd);
    if (declBody.includes("<")) return false;
    const pseudoRe = /\s*(?:version|encoding|standalone)\s*=\s*(?:"[^"<>]*"|'[^'<>]*')\s*/gu;
    let consumed = 0;
    for (const m of declBody.matchAll(pseudoRe)) {
      if (m.index !== consumed) return false;
      consumed = m.index + m[0].length;
    }
    if (consumed !== declBody.length) return false;
    i = declEnd + 2;
  }

  const stack = [];
  let rootSeen = false;

  while (i < len) {
    if (normalized[i] !== "<") {
      const nextLt = normalized.indexOf("<", i);
      const chunk = nextLt === -1 ? normalized.slice(i) : normalized.slice(i, nextLt);
      if (chunk.includes("]]>")) return false;
      const decoded = decodeXmlEntities(chunk);
      if (decoded === null) return false;
      if (decoded.trim().length > 0) {
        if (stack.length === 0) return false;
        if (!SAFE_SVG_TEXT_CONTAINERS.has(stack[stack.length - 1])) return false;
      }
      i = nextLt === -1 ? len : nextLt;
      continue;
    }

    // XML comments: <!-- ... --> (reject '--' inside comment body per XML 1.0)
    if (normalized.startsWith("<!--", i)) {
      const end = normalized.indexOf("-->", i + 4);
      if (end === -1) return false;
      const body = normalized.slice(i + 4, end);
      if (body.includes("--") || body.endsWith("-")) return false;
      i = end + 3;
      continue;
    }

    // Reject <!DOCTYPE, <!ENTITY, <![CDATA[, and any <?...?> processing instruction
    if (normalized.startsWith("<!", i) || normalized.startsWith("<?", i)) {
      return false;
    }

    // Closing tag: </name>
    if (normalized.startsWith("</", i)) {
      if (stack.length === 0) return false;
      i += 2;
      const nameStart = i;
      while (i < len && !isXmlWhitespace(normalized[i]) && normalized[i] !== ">") i++;
      const tagName = normalized.slice(nameStart, i);
      if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(tagName)) return false;
      while (i < len && isXmlWhitespace(normalized[i])) i++;
      if (normalized[i] !== ">") return false;
      i++;
      const expected = stack.pop();
      if (expected !== tagName) return false;
      continue;
    }

    // Opening or self-closing tag: <name ...> or <name .../>
    if (rootSeen && stack.length === 0) return false;
    i++; // consume '<'
    const nameStart = i;
    while (
      i < len &&
      !isXmlWhitespace(normalized[i]) &&
      normalized[i] !== "/" &&
      normalized[i] !== ">"
    ) {
      i++;
    }
    const tagName = normalized.slice(nameStart, i);
    // Reject namespace prefixes (any ':') and non-allowlisted tags
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(tagName) || !SAFE_SVG_ELEMENTS.has(tagName)) {
      return false;
    }

    const isRoot = !rootSeen;
    if (isRoot) {
      if (tagName !== "svg") return false;
      rootSeen = true;
    }

    const seenAttrs = new Set();
    let hasSvgXmlns = false;

    while (i < len) {
      const hadWs = i < len && isXmlWhitespace(normalized[i]);
      while (i < len && isXmlWhitespace(normalized[i])) i++;
      if (i >= len) return false;

      if (normalized[i] === ">") {
        if (isRoot && !hasSvgXmlns) return false;
        i++;
        stack.push(tagName);
        if (stack.length > MAX_SVG_DEPTH) return false;
        break;
      }

      if (normalized[i] === "/" && normalized[i + 1] === ">") {
        if (isRoot && !hasSvgXmlns) return false;
        i += 2;
        break;
      }

      if (!hadWs) return false;

      const attrStart = i;
      while (
        i < len &&
        !isXmlWhitespace(normalized[i]) &&
        normalized[i] !== "=" &&
        normalized[i] !== "/" &&
        normalized[i] !== ">"
      ) {
        i++;
      }
      const attrName = normalized.slice(attrStart, i);
      // Reject namespace-prefixed attributes (including xmlns:*, xlink:*, x:href)
      if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(attrName)) return false;
      if (seenAttrs.has(attrName)) return false;
      seenAttrs.add(attrName);

      if (attrName === "xmlns") {
        if (!isRoot) return false;
      } else if (!SAFE_SVG_ATTRS.has(attrName)) {
        return false;
      }

      while (i < len && isXmlWhitespace(normalized[i])) i++;
      if (normalized[i] !== "=") return false;
      i++;
      while (i < len && isXmlWhitespace(normalized[i])) i++;

      const quote = normalized[i];
      if (quote !== '"' && quote !== "'") return false;
      i++;
      const valStart = i;
      while (i < len && normalized[i] !== quote) {
        if (normalized[i] === "<") return false;
        i++;
      }
      if (i >= len) return false;
      const rawValue = normalized.slice(valStart, i);
      i++; // consume closing quote

      if (!isSafeSvgAttrValue(attrName, rawValue)) return false;
      if (attrName === "xmlns") hasSvgXmlns = true;
    }
  }

  return rootSeen && stack.length === 0;
}

/**
 * Matches takosumi-store's `validateListingIconBytes` signature/header checks.
 */
export function validateIconBytes(ext, bytes) {
  if (bytes.length === 0 || bytes.length > MAX_ICON_BYTES) {
    return {
      ok: false,
      reason: `Icon size must be 1..${MAX_ICON_BYTES} bytes (got ${bytes.length})`,
    };
  }
  const mediaType = ICON_MEDIA_TYPE_BY_EXT.get(ext.toLowerCase());
  if (!mediaType) {
    return {
      ok: false,
      reason: `Unsupported icon extension "${ext}" (allowed: .svg, .png, .jpg, .jpeg, .gif, .webp, .avif)`,
    };
  }
  switch (mediaType) {
    case "image/png":
      return startsWithBytes(bytes, [137, 80, 78, 71, 13, 10, 26, 10])
        ? { ok: true, mediaType }
        : { ok: false, reason: "Icon file does not have a valid PNG signature" };
    case "image/jpeg":
      return startsWithBytes(bytes, [0xff, 0xd8, 0xff])
        ? { ok: true, mediaType }
        : { ok: false, reason: "Icon file does not have a valid JPEG signature" };
    case "image/gif": {
      const hdr = asciiSlice(bytes, 0, 6);
      return hdr === "GIF87a" || hdr === "GIF89a"
        ? { ok: true, mediaType }
        : { ok: false, reason: "Icon file does not have a valid GIF signature" };
    }
    case "image/webp":
      return asciiSlice(bytes, 0, 4) === "RIFF" && asciiSlice(bytes, 8, 12) === "WEBP"
        ? { ok: true, mediaType }
        : { ok: false, reason: "Icon file does not have a valid WebP signature" };
    case "image/avif": {
      const brand = asciiSlice(bytes, 8, 12);
      return asciiSlice(bytes, 4, 8) === "ftyp" && (brand === "avif" || brand === "avis")
        ? { ok: true, mediaType }
        : { ok: false, reason: "Icon file does not have a valid AVIF signature" };
    }
    case "image/svg+xml":
      return safeSvg(bytes)
        ? { ok: true, mediaType }
        : {
            ok: false,
            reason:
              "SVG icon failed safeSvg check (must be strict UTF-8 static <svg xmlns=\"http://www.w3.org/2000/svg\"> with no DOCTYPE/ENTITY/CDATA, namespace prefixes, active/SMIL elements, event handlers, href/style attributes, or external url() references)",
          };
    default:
      return { ok: false, reason: `Unsupported media type: ${mediaType}` };
  }
}

/**
 * Validates a repository-root-relative file path (e.g., iconUrl).
 */
export function normalizeRepoRelativePath(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > 1024) return null;
  if (
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(value) ||
    value.startsWith("/") ||
    value.startsWith("\\") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return null;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (decoded.startsWith("/") || decoded.includes("\\")) return null;
  const segments = decoded.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) return null;
  return segments.join("/");
}

/**
 * Validates a Takosumi / Store modulePath, allowing "." for root-directory modules.
 */
export function normalizeModulePath(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === ".") return ".";
  return normalizeRepoRelativePath(value);
}

/**
 * Validates a literal POSIX manifest entry path per Edge Forms 1.0.0 specs
 * (no URI decoding; UTF-8 byte length <= 1024; exact case-sensitive match).
 */
export function normalizeManifestPath(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (Buffer.byteLength(raw, "utf8") > MAX_MANIFEST_PATH_UTF8_BYTES) return null;
  if (
    raw.startsWith("/") ||
    raw.endsWith("/") ||
    raw.includes("\\") ||
    raw.includes("?") ||
    raw.includes("#") ||
    /[\u0000-\u001f\u007f]/u.test(raw)
  ) {
    return null;
  }
  const segments = raw.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) return null;
  return raw;
}

export function isValidPinnedRawGithubUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > MAX_MANIFEST_URL_CHARS) {
    return { ok: false, reason: "must be a non-empty ASCII URL <= 8192 chars" };
  }
  if (rawUrl.includes("?") || rawUrl.includes("#")) {
    return { ok: false, reason: "must not contain query string or fragment" };
  }
  if (rawUrl.includes("\\")) {
    return { ok: false, reason: "must not contain backslash path separators" };
  }
  if (/%(?:2e|2f|5c)/iu.test(rawUrl)) {
    return {
      ok: false,
      reason: "must not contain percent-encoded dot or path separator sequences (%2e/%2f/%5c)",
    };
  }
  const m = RAW_GITHUB_PINNED_URL_RE.exec(rawUrl);
  if (!m) {
    return {
      ok: false,
      reason:
        "must be pinned to https://raw.githubusercontent.com/<org>/<repo>/<40-hex-sha>/... (ASCII percent-encoded, no query/fragment)",
    };
  }
  const [, owner, repo, sha, pathPart] = m;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") {
    return { ok: false, reason: "must not use dot-segments in owner or repository name" };
  }
  if (sha === ALL_ZERO_SHA40) {
    return { ok: false, reason: "uses placeholder all-zero commit SHA" };
  }
  if (owner === "OWNER" && repo === "REPO") {
    return { ok: false, reason: "uses placeholder OWNER/REPO coordinates" };
  }
  const segments = pathPart.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return { ok: false, reason: "must not contain empty or dot path segments" };
    }
    let decoded;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return { ok: false, reason: "contains invalid percent-encoding in URL path" };
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\")
    ) {
      return { ok: false, reason: "must not contain dot-segment or separator traversal" };
    }
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "is not a valid URL" };
  }
  if (
    parsed.href !== rawUrl ||
    parsed.origin !== "https://raw.githubusercontent.com" ||
    parsed.pathname !== `/${owner}/${repo}/${sha}/${pathPart}`
  ) {
    return {
      ok: false,
      reason: "must be canonically normalized (URL normalization must not alter owner, repo, SHA, or path)",
    };
  }
  return { ok: true, owner, repo, sha, path: pathPart };
}

function isInsideOrEqualDir(parentDir, targetPath) {
  const rel = path.relative(parentDir, targetPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Walks every path segment from `realRootDir` using `lstatSync`, rejecting any
 * symlink component (ancestor or leaf) and verifying canonical containment inside
 * `realRootDir`.
 */
function resolveSafePathInsideRoot(realRootDir, relPath, { expectedType = null } = {}) {
  if (typeof relPath !== "string" || relPath.length === 0) {
    return { ok: false, exists: false, reason: "invalid_path", absPath: realRootDir };
  }
  const normalized = relPath === "." ? "" : relPath.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.includes("\0")) {
    return { ok: false, exists: false, reason: "invalid_path", absPath: realRootDir };
  }

  let cur = realRootDir;
  let lst;
  try {
    lst = lstatSync(cur);
  } catch {
    return { ok: false, exists: false, reason: "missing", absPath: cur };
  }

  if (normalized !== "") {
    const segments = normalized.split("/");
    let walked = "";
    for (const seg of segments) {
      if (!seg || seg === "." || seg === "..") {
        return { ok: false, exists: false, reason: "invalid_path", absPath: cur };
      }
      walked = walked ? `${walked}/${seg}` : seg;
      cur = path.join(cur, seg);
      try {
        lst = lstatSync(cur);
      } catch (err) {
        if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
          return { ok: false, exists: false, reason: "missing", absPath: cur };
        }
        return {
          ok: false,
          exists: false,
          reason: "io_error",
          message: err instanceof Error ? err.message : String(err),
          absPath: cur,
        };
      }
      if (lst.isSymbolicLink()) {
        return {
          ok: false,
          exists: true,
          reason: "symlink",
          symlinkAt: walked,
          absPath: cur,
        };
      }
    }
  }

  let realTarget;
  try {
    realTarget = realpathSync(cur);
  } catch (err) {
    return {
      ok: false,
      exists: false,
      reason: "io_error",
      message: err instanceof Error ? err.message : String(err),
      absPath: cur,
    };
  }
  if (!isInsideOrEqualDir(realRootDir, realTarget)) {
    return { ok: false, exists: true, reason: "outside_root", absPath: cur, realPath: realTarget };
  }
  if (expectedType === "file" && !lst.isFile()) {
    return { ok: false, exists: true, reason: "not_file", absPath: cur, realPath: realTarget, stat: lst };
  }
  if (expectedType === "dir" && !lst.isDirectory()) {
    return { ok: false, exists: true, reason: "not_dir", absPath: cur, realPath: realTarget, stat: lst };
  }
  return { ok: true, exists: true, absPath: cur, realPath: realTarget, stat: lst };
}

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function walkDirectoryNoSymlinks(dir, relPrefix = "", symlinksFound = []) {
  const files = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const lst = lstatSync(abs);
    if (lst.isSymbolicLink()) {
      symlinksFound.push(rel);
      continue;
    }
    if (lst.isDirectory()) {
      files.push(...walkDirectoryNoSymlinks(abs, rel, symlinksFound));
    } else if (lst.isFile()) {
      files.push({ abs, rel, size: lst.size });
    }
  }
  return files;
}

// ============================================================================
// Lightweight HCL Lexer & Static Analyzer (.tofu precedence, unquoted labels,
// comments, strings, heredocs, ${...} interpolations, vendored local modules)
// ============================================================================

function isHclIdentStart(ch) {
  return ch === "_" || /^\p{ID_Start}$/u.test(ch);
}

function isHclIdentPart(ch) {
  return ch === "-" || ch === "_" || /^\p{ID_Continue}$/u.test(ch);
}

function isHclLabelToken(tok) {
  return tok?.type === "string" || tok?.type === "ident";
}

export function scanHcl(source) {
  const codeTokens = [];
  const exprTokens = [];
  const errors = [];
  const n = source.length;
  let i = 0;
  let line = 1;

  function emit(tok, inInterp) {
    exprTokens.push(tok);
    if (!inInterp) {
      codeTokens.push(tok);
    }
  }

  function scanQuotedString(inInterp) {
    const startLine = line;
    i++; // consume opening "
    let value = "";
    let hasInterpolation = false;
    let closed = false;
    while (i < n) {
      const ch = source[i];
      if (ch === "\n") {
        line++;
        i++;
        value += ch;
        continue;
      }
      if (ch === "\\") {
        const next = source[i + 1] ?? "";
        if (next === "u" || next === "U") {
          const digits = next === "u" ? 4 : 8;
          const hex = source.slice(i + 2, i + 2 + digits);
          const cp = /^[0-9A-Fa-f]+$/u.test(hex) && hex.length === digits
            ? Number.parseInt(hex, 16)
            : -1;
          if (cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            errors.push(`invalid Unicode escape in HCL string at line ${line}`);
          } else {
            value += String.fromCodePoint(cp);
          }
          i += 2 + digits;
          continue;
        }
        if (next === "n") value += "\n";
        else if (next === "t") value += "\t";
        else if (next === "r") value += "\r";
        else if (next === "\\" || next === '"') value += next;
        else errors.push(`invalid escape in HCL string at line ${line}`);
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++; // consume closing "
        closed = true;
        break;
      }
      if ((ch === "$" || ch === "%") && source[i + 1] === ch && source[i + 2] === "{") {
        value += ch + "{";
        i += 3;
        continue;
      }
      if ((ch === "$" || ch === "%") && source[i + 1] === "{") {
        hasInterpolation = true;
        i += 2;
        scanExpressionMode(true);
        continue;
      }
      value += ch;
      i++;
    }
    if (!closed) errors.push(`unterminated HCL string at line ${startLine}`);
    emit({ type: hasInterpolation ? "template" : "string", value, line: startLine }, inInterp);
  }

  function scanHeredoc(marker, indented, inInterp) {
    const startLine = line;
    if (source[i] === "\r") i++;
    if (source[i] === "\n") {
      i++;
      line++;
    }
    while (i < n) {
      const lineStart = i;
      let lineEnd = i;
      while (lineEnd < n && source[lineEnd] !== "\n") {
        lineEnd++;
      }
      let rawLine = source.slice(lineStart, lineEnd);
      if (rawLine.endsWith("\r")) rawLine = rawLine.slice(0, -1);
      const candidate = indented ? rawLine.replace(/^[ \t]*/u, "") : rawLine;
      if (candidate === marker) {
        i = lineEnd < n ? lineEnd + 1 : lineEnd;
        if (lineEnd < n) line++;
        emit({ type: "template", value: "", line: startLine }, inInterp);
        return;
      }
      let j = lineStart;
      while (j < lineEnd) {
        const ch = source[j];
        if ((ch === "$" || ch === "%") && source[j + 1] === ch && source[j + 2] === "{") {
          j += 3;
          continue;
        }
        if ((ch === "$" || ch === "%") && source[j + 1] === "{") {
          i = j + 2;
          scanExpressionMode(true);
          j = i;
          lineEnd = i;
          while (lineEnd < n && source[lineEnd] !== "\n") {
            lineEnd++;
          }
          continue;
        }
        j++;
      }
      i = lineEnd < n ? lineEnd + 1 : lineEnd;
      if (lineEnd < n) line++;
    }
    errors.push(`unterminated HCL heredoc at line ${startLine}`);
    emit({ type: "template", value: "", line: startLine }, inInterp);
  }

  function scanExpressionMode(inInterp) {
    let interpBraceDepth = 0;
    while (i < n) {
      const ch = source[i];
      if (ch === " " || ch === "\t" || ch === "\r") {
        i++;
        continue;
      }
      if (ch === "\n") {
        line++;
        i++;
        continue;
      }
      if (ch === "#" || (ch === "/" && source[i + 1] === "/")) {
        while (i < n && source[i] !== "\n") i++;
        continue;
      }
      if (ch === "/" && source[i + 1] === "*") {
        const startLine = line;
        i += 2;
        let closed = false;
        while (i < n) {
          if (source[i] === "\n") line++;
          if (source[i] === "*" && source[i + 1] === "/") {
            i += 2;
            closed = true;
            break;
          }
          i++;
        }
        if (!closed) errors.push(`unterminated HCL block comment at line ${startLine}`);
        continue;
      }
      if (ch === '"') {
        scanQuotedString(inInterp);
        continue;
      }
      if (ch === "<" && source[i + 1] === "<") {
        let j = i + 2;
        let indented = false;
        if (source[j] === "-") {
          indented = true;
          j++;
        }
        const mStart = j;
        const first = source.codePointAt(j);
        if (first !== undefined && isHclIdentStart(String.fromCodePoint(first))) {
          j += first > 0xffff ? 2 : 1;
          while (j < n) {
            const cp = source.codePointAt(j);
            const char = String.fromCodePoint(cp);
            if (!isHclIdentPart(char)) break;
            j += cp > 0xffff ? 2 : 1;
          }
          const marker = source.slice(mStart, j);
          if ((source[j] === "\r" && source[j + 1] === "\n") || source[j] === "\n") {
            i = j;
            scanHeredoc(marker, indented, inInterp);
            continue;
          }
        }
        errors.push(`invalid HCL heredoc marker at line ${line}`);
        i += 2;
        continue;
      }
      if (inInterp && ch === "}") {
        if (interpBraceDepth === 0) {
          i++;
          return;
        }
        interpBraceDepth--;
        emit({ type: "punct", value: "}", line }, true);
        i++;
        continue;
      }
      if (inInterp && ch === "{") {
        interpBraceDepth++;
        emit({ type: "punct", value: "{", line }, true);
        i++;
        continue;
      }
      if (isHclIdentStart(String.fromCodePoint(source.codePointAt(i)))) {
        const start = i;
        i += source.codePointAt(i) > 0xffff ? 2 : 1;
        while (i < n) {
          const cp = source.codePointAt(i);
          if (!isHclIdentPart(String.fromCodePoint(cp))) break;
          i += cp > 0xffff ? 2 : 1;
        }
        emit({ type: "ident", value: source.slice(start, i), line }, inInterp);
        continue;
      }
      if (ch >= "0" && ch <= "9") {
        const start = i;
        while (i < n && /[0-9a-zA-Z._]/u.test(source[i])) i++;
        emit({ type: "number", value: source.slice(start, i), line }, inInterp);
        continue;
      }
      emit({ type: "punct", value: ch, line }, inInterp);
      i++;
    }
    if (inInterp) errors.push(`unterminated HCL interpolation at line ${line}`);
  }

  scanExpressionMode(false);
  return { codeTokens, exprTokens, errors };
}

function findMatchingBrace(tokens, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    if (tokens[i].type === "punct" && tokens[i].value === "{") {
      depth++;
    } else if (tokens[i].type === "punct" && tokens[i].value === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function hasDirectBooleanAttr(tokens, bodyStart, bodyEnd, attrName, expectedValue) {
  let depth = 0;
  for (let i = bodyStart; i < bodyEnd; i++) {
    const tok = tokens[i];
    if (tok.type === "punct" && (tok.value === "{" || tok.value === "[" || tok.value === "(")) {
      depth++;
      continue;
    }
    if (tok.type === "punct" && (tok.value === "}" || tok.value === "]" || tok.value === ")")) {
      depth--;
      continue;
    }
    if (depth === 0 && tok.type === "ident" && tok.value === attrName) {
      const eq = tokens[i + 1];
      const val = tokens[i + 2];
      if (
        eq?.type === "punct" &&
        eq.value === "=" &&
        val?.type === "ident" &&
        val.value === expectedValue
      ) {
        return true;
      }
    }
  }
  return false;
}

function getDirectStringAttr(tokens, bodyStart, bodyEnd, attrName) {
  let depth = 0;
  for (let i = bodyStart; i < bodyEnd; i++) {
    const tok = tokens[i];
    if (tok.type === "punct" && (tok.value === "{" || tok.value === "[" || tok.value === "(")) {
      depth++;
      continue;
    }
    if (tok.type === "punct" && (tok.value === "}" || tok.value === "]" || tok.value === ")")) {
      depth--;
      continue;
    }
    if (depth === 0 && tok.type === "ident" && tok.value === attrName) {
      const eq = tokens[i + 1];
      const val = tokens[i + 2];
      if (eq?.type === "punct" && eq.value === "=") {
        if (val?.type === "string") {
          return { present: true, value: val.value, line: val.line };
        }
        return { present: true, value: null, line: tok.line };
      }
    }
  }
  return { present: false, value: null, line: null };
}

function resourceHasCreateBeforeDestroy(tokens, bodyStart, bodyEnd) {
  let depth = 0;
  for (let i = bodyStart; i < bodyEnd; i++) {
    const tok = tokens[i];
    if (tok.type === "punct" && tok.value === "{") {
      depth++;
      continue;
    }
    if (tok.type === "punct" && tok.value === "}") {
      depth--;
      continue;
    }
    if (depth === 0 && tok.type === "ident" && tok.value === "lifecycle") {
      const next = tokens[i + 1];
      if (next?.type === "punct" && next.value === "{") {
        const closeIdx = findMatchingBrace(tokens, i + 1);
        if (closeIdx !== -1 && closeIdx < bodyEnd) {
          if (hasDirectBooleanAttr(tokens, i + 2, closeIdx, "create_before_destroy", "true")) {
            return true;
          }
          i = closeIdx;
        }
      }
    }
  }
  return false;
}

function isOpenTofuOverrideFile(name) {
  const lower = name.toLowerCase();
  return (
    lower === "override.tf" ||
    lower === "override.tofu" ||
    lower === "override.tf.json" ||
    lower === "override.tofu.json" ||
    lower.endsWith("_override.tf") ||
    lower.endsWith("_override.tofu") ||
    lower.endsWith("_override.tf.json") ||
    lower.endsWith("_override.tofu.json")
  );
}

function isOpenTofuJsonFile(name) {
  const lower = name.toLowerCase();
  return lower.endsWith(".tf.json") || lower.endsWith(".tofu.json");
}

function isAutoLoadedTfvarsFile(name) {
  const lower = name.toLowerCase();
  return (
    lower === "terraform.tfvars" ||
    lower === "terraform.tfvars.json" ||
    lower.endsWith(".auto.tfvars") ||
    lower.endsWith(".auto.tfvars.json")
  );
}

function isAllowedEdgeProviderSource(rawSource) {
  if (typeof rawSource !== "string") return false;
  const normalized = rawSource.trim().toLowerCase();
  return (
    normalized === ALLOWED_OPENTOFU_PROVIDER ||
    normalized === ALLOWED_OPENTOFU_PROVIDER_SHORTHAND
  );
}

function extractRequiredProviders(tokens, bodyStart, bodyEnd, relFile, declaredSources, allowedNames, securityErrors) {
  let i = bodyStart;
  while (i < bodyEnd) {
    const tok = tokens[i];
    if (
      tok.type === "ident" &&
      tok.value === "required_providers" &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1].value === "{"
    ) {
      const rpClose = findMatchingBrace(tokens, i + 1);
      if (rpClose !== -1 && rpClose < bodyEnd) {
        let j = i + 2;
        while (j < rpClose) {
          const nameTok = tokens[j];
          if (
            isHclLabelToken(nameTok) &&
            tokens[j + 1]?.type === "punct" &&
            tokens[j + 1].value === "=" &&
            tokens[j + 2]?.type === "punct" &&
            tokens[j + 2].value === "{"
          ) {
            const objClose = findMatchingBrace(tokens, j + 2);
            if (objClose !== -1 && objClose < rpClose) {
              const srcAttr = getDirectStringAttr(tokens, j + 3, objClose, "source");
              if (!srcAttr.present || typeof srcAttr.value !== "string" || !srcAttr.value.trim()) {
                securityErrors.push(
                  `${relFile}:${nameTok.line}: required_providers.${nameTok.value} must declare a static string source "${ALLOWED_OPENTOFU_PROVIDER}"`,
                );
                declaredSources.set(nameTok.value, "<missing>");
              } else {
                declaredSources.set(nameTok.value, srcAttr.value);
                if (isAllowedEdgeProviderSource(srcAttr.value)) {
                  allowedNames.add(nameTok.value);
                } else {
                  securityErrors.push(
                    `${relFile}:${srcAttr.line ?? nameTok.line}: disallowed OpenTofu provider "${srcAttr.value}" in required_providers.${nameTok.value} (only "${ALLOWED_OPENTOFU_PROVIDER}" is allowed)`,
                  );
                }
              }
              j = objClose + 1;
              continue;
            }
          }
          if (tokens[j].type === "punct" && tokens[j].value === "{") {
            const innerClose = findMatchingBrace(tokens, j);
            if (innerClose !== -1 && innerClose < rpClose) {
              j = innerClose + 1;
              continue;
            }
          }
          j++;
        }
        i = rpClose + 1;
        continue;
      }
    }
    if (tok.type === "punct" && tok.value === "{") {
      const closeIdx = findMatchingBrace(tokens, i);
      if (closeIdx !== -1 && closeIdx < bodyEnd) {
        i = closeIdx + 1;
        continue;
      }
    }
    i++;
  }
}

function getDirectProviderRefAttr(tokens, bodyStart, bodyEnd) {
  let depth = 0;
  for (let i = bodyStart; i < bodyEnd; i++) {
    const tok = tokens[i];
    if (tok.type === "punct" && (tok.value === "{" || tok.value === "[" || tok.value === "(")) {
      depth++;
      continue;
    }
    if (tok.type === "punct" && (tok.value === "}" || tok.value === "]" || tok.value === ")")) {
      depth--;
      continue;
    }
    if (depth === 0 && tok.type === "ident" && tok.value === "provider") {
      const eq = tokens[i + 1];
      const val = tokens[i + 2];
      if (eq?.type === "punct" && eq.value === "=") {
        if (val?.type === "ident") {
          return { present: true, name: val.value, line: val.line };
        }
        return { present: true, name: null, line: tok.line };
      }
    }
  }
  return { present: false, name: null, line: null };
}

function providerPrefixFromResourceType(typeName) {
  const idx = typeName.indexOf("_");
  return idx === -1 ? typeName : typeName.slice(0, idx);
}

/**
 * Validates `.terraform.lock.hcl` using the HCL lexer and ensures every declared
 * provider block is strictly `registry.opentofu.org/takos-inc/edge`.
 */
export function validateLockfileContent(lockContent) {
  const { codeTokens, errors: lexErrors } = scanHcl(lockContent);
  const providers = [];
  const errors = [...lexErrors];
  let i = 0;
  while (i < codeTokens.length) {
    const tok = codeTokens[i];
    if (tok.type === "ident" && tok.value === "provider") {
      const addrTok = codeTokens[i + 1];
      const openTok = codeTokens[i + 2];
      if (addrTok?.type === "string" && openTok?.type === "punct" && openTok.value === "{") {
        const closeIdx = findMatchingBrace(codeTokens, i + 2);
        if (closeIdx !== -1) {
          providers.push(addrTok.value);
          if (addrTok.value.toLowerCase() !== ALLOWED_OPENTOFU_PROVIDER) {
            errors.push(
              `declares disallowed provider "${addrTok.value}" (only "${ALLOWED_OPENTOFU_PROVIDER}" is allowed)`,
            );
          }
          i = closeIdx + 1;
          continue;
        }
      }
      errors.push(`contains malformed provider lock block at line ${tok.line}`);
      break;
    }
    errors.push(`contains unexpected top-level token "${tok.value}" at line ${tok.line}`);
    break;
  }
  if (providers.length === 0 && errors.length === 0) {
    errors.push("does not contain a valid provider lock block");
  }
  return { ok: errors.length === 0 && providers.length > 0, providers, errors };
}

/**
 * Selects regular OpenTofu configuration files in a directory following OpenTofu
 * extension precedence: `.tofu` overrides `.tf` when both share the same basename.
 * Excludes override files (`override.tf`, `*_override.tf`, etc.) and JSON configs.
 */
export function selectOpenTofuFiles(dir) {
  const entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile());
  const byStem = new Map();
  for (const entry of entries) {
    if (isOpenTofuOverrideFile(entry.name) || isOpenTofuJsonFile(entry.name)) {
      continue;
    }
    if (entry.name.endsWith(".tofu")) {
      const stem = entry.name.slice(0, -".tofu".length);
      byStem.set(stem, entry.name);
    } else if (entry.name.endsWith(".tf")) {
      const stem = entry.name.slice(0, -".tf".length);
      if (!byStem.has(stem)) {
        byStem.set(stem, entry.name);
      }
    }
  }
  return [...byStem.values()].sort((a, b) => a.localeCompare(b));
}

export function analyzeTfFiles(moduleDir, realRootDir = null) {
  const outputs = new Map(); // name -> { file, line, sensitive, ephemeral }
  const variables = new Map(); // name -> { file, line, hasDefault, defaultValue }
  const rotatableResources = []; // { file, line, type, name, hasCreateBeforeDestroy }
  const volatileCalls = []; // { file, line, fn }
  const securityErrors = []; // disallowed files, symlinks, untrusted providers/modules, duplicates
  const disallowedFiles = [];
  const visitedDirs = new Set();

  function scanDirectory(dir, relPrefix, isRootModule) {
    let realDir;
    try {
      realDir = realpathSync(dir);
    } catch (err) {
      securityErrors.push(
        `Cannot resolve OpenTofu directory "${relPrefix || "."}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    }
    if (realRootDir && !isInsideOrEqualDir(realRootDir, realDir)) {
      securityErrors.push(
        `OpenTofu module directory "${relPrefix || "."}" resolves outside repository root`,
      );
      return 0;
    }
    if (visitedDirs.has(realDir)) return 0;
    visitedDirs.add(realDir);

    const rawEntries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const byStem = new Map();
    for (const entry of rawEntries) {
      const abs = path.join(dir, entry.name);
      const relFile = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const lst = lstatSync(abs);
      if (lst.isSymbolicLink()) {
        securityErrors.push(`${relFile}: symlinks are not allowed inside OpenTofu modules`);
        continue;
      }
      if (!lst.isFile()) continue;

      if (isOpenTofuOverrideFile(entry.name)) {
        disallowedFiles.push(relFile);
        securityErrors.push(
          `${relFile}: OpenTofu override files (override.tf / *_override.tf / *.tf.json) are not allowed`,
        );
        continue;
      }
      if (isOpenTofuJsonFile(entry.name)) {
        disallowedFiles.push(relFile);
        securityErrors.push(
          `${relFile}: OpenTofu JSON configuration files (.tf.json / .tofu.json) are not allowed`,
        );
        continue;
      }
      if (isAutoLoadedTfvarsFile(entry.name)) {
        disallowedFiles.push(relFile);
        securityErrors.push(
          `${relFile}: auto-loaded OpenTofu variable files (terraform.tfvars / *.auto.tfvars) are not allowed`,
        );
        continue;
      }

      if (entry.name.endsWith(".tofu")) {
        const stem = entry.name.slice(0, -".tofu".length);
        byStem.set(stem, entry.name);
      } else if (entry.name.endsWith(".tf")) {
        const stem = entry.name.slice(0, -".tf".length);
        if (!byStem.has(stem)) {
          byStem.set(stem, entry.name);
        }
      }
    }

    const fileNames = [...byStem.values()].sort((a, b) => a.localeCompare(b));
    const parsedFiles = [];
    const declaredProviderSources = new Map();
    const allowedEdgeProviderNames = new Set();

    // Pass 1: tokenize files and collect required_providers declarations across this module directory
    for (const fileName of fileNames) {
      const relFile = relPrefix ? `${relPrefix}/${fileName}` : fileName;
      const abs = path.join(dir, fileName);
      const source = readFileSync(abs, "utf8");
      const { codeTokens, exprTokens, errors: lexErrors } = scanHcl(source);
      for (const error of lexErrors) securityErrors.push(`${relFile}: ${error}`);
      parsedFiles.push({ relFile, codeTokens, exprTokens });

      let i = 0;
      while (i < codeTokens.length) {
        const tok = codeTokens[i];
        if (
          tok.type === "ident" &&
          tok.value === "terraform" &&
          codeTokens[i + 1]?.type === "punct" &&
          codeTokens[i + 1].value === "{"
        ) {
          const closeIdx = findMatchingBrace(codeTokens, i + 1);
          if (closeIdx !== -1) {
            extractRequiredProviders(
              codeTokens,
              i + 2,
              closeIdx,
              relFile,
              declaredProviderSources,
              allowedEdgeProviderNames,
              securityErrors,
            );
            i = closeIdx + 1;
            continue;
          }
        }
        if (tok.type === "punct" && tok.value === "{") {
          const closeIdx = findMatchingBrace(codeTokens, i);
          if (closeIdx !== -1) {
            i = closeIdx + 1;
            continue;
          }
        }
        i++;
      }
    }

    const localModuleSources = [];

    function inspectProviderBackedBlock(
      tokens,
      kindTok,
      typeTok,
      nameTok,
      openIdx,
      closeIdx,
      relFile,
    ) {
      const explicitProvider = getDirectProviderRefAttr(tokens, openIdx + 1, closeIdx);
      const providerLocalName = explicitProvider.present
        ? explicitProvider.name
        : providerPrefixFromResourceType(typeTok.value);
      if (!providerLocalName || !allowedEdgeProviderNames.has(providerLocalName)) {
        securityErrors.push(
          relFile + ":" + kindTok.line + ": " + kindTok.value + " \"" + typeTok.value +
          "\".\"" + nameTok.value + "\" uses disallowed provider \"" +
          (providerLocalName ?? "<dynamic>") + "\" (only \"" + ALLOWED_OPENTOFU_PROVIDER + "\" is allowed)",
        );
      }
      if (kindTok.value === "resource" && ROTATABLE_EDGE_RESOURCES.has(typeTok.value)) {
        rotatableResources.push({
          file: relFile,
          line: kindTok.line,
          type: typeTok.value,
          name: nameTok.value,
          hasCreateBeforeDestroy: resourceHasCreateBeforeDestroy(
            tokens,
            openIdx + 1,
            closeIdx,
          ),
        });
      }
    }

    // Pass 2: inspect outputs, variables, providers, resources, data/ephemeral blocks, modules, volatile calls
    for (const { relFile, codeTokens, exprTokens } of parsedFiles) {
      let i = 0;
      while (i < codeTokens.length) {
        const tok = codeTokens[i];
        if (tok.type === "ident" && tok.value === "output") {
          const nameTok = codeTokens[i + 1];
          const openTok = codeTokens[i + 2];
          if (isHclLabelToken(nameTok) && openTok?.type === "punct" && openTok.value === "{") {
            const closeIdx = findMatchingBrace(codeTokens, i + 2);
            if (closeIdx !== -1) {
              if (isRootModule) {
                if (outputs.has(nameTok.value)) {
                  const prev = outputs.get(nameTok.value);
                  securityErrors.push(
                    `${relFile}:${tok.line}: duplicate output "${nameTok.value}" (already declared in ${prev.file}:${prev.line})`,
                  );
                }
                const sensitive = hasDirectBooleanAttr(
                  codeTokens,
                  i + 3,
                  closeIdx,
                  "sensitive",
                  "true",
                );
                const ephemeral = hasDirectBooleanAttr(
                  codeTokens,
                  i + 3,
                  closeIdx,
                  "ephemeral",
                  "true",
                );
                outputs.set(nameTok.value, {
                  file: relFile,
                  line: tok.line,
                  sensitive,
                  ephemeral,
                });
              }
              i = closeIdx + 1;
              continue;
            }
          }
        } else if (tok.type === "ident" && tok.value === "variable") {
          const nameTok = codeTokens[i + 1];
          const openTok = codeTokens[i + 2];
          if (isHclLabelToken(nameTok) && openTok?.type === "punct" && openTok.value === "{") {
            const closeIdx = findMatchingBrace(codeTokens, i + 2);
            if (closeIdx !== -1) {
              if (isRootModule) {
                if (variables.has(nameTok.value)) {
                  const prev = variables.get(nameTok.value);
                  securityErrors.push(
                    `${relFile}:${tok.line}: duplicate variable "${nameTok.value}" (already declared in ${prev.file}:${prev.line})`,
                  );
                }
                const def = getDirectStringAttr(codeTokens, i + 3, closeIdx, "default");
                variables.set(nameTok.value, {
                  file: relFile,
                  line: tok.line,
                  hasDefault: def.present,
                  defaultValue: def.value,
                });
              }
              i = closeIdx + 1;
              continue;
            }
          }
        } else if (tok.type === "ident" && tok.value === "provider") {
          const nameTok = codeTokens[i + 1];
          const openTok = codeTokens[i + 2];
          if (isHclLabelToken(nameTok) && openTok?.type === "punct" && openTok.value === "{") {
            const closeIdx = findMatchingBrace(codeTokens, i + 2);
            if (closeIdx !== -1) {
              if (!allowedEdgeProviderNames.has(nameTok.value)) {
                securityErrors.push(
                  `${relFile}:${tok.line}: disallowed provider block "${nameTok.value}" (must map to "${ALLOWED_OPENTOFU_PROVIDER}" in terraform.required_providers)`,
                );
              }
              i = closeIdx + 1;
              continue;
            }
          }
        } else if (
          tok.type === "ident" &&
          (tok.value === "resource" || tok.value === "data" || tok.value === "ephemeral")
        ) {
          const typeTok = codeTokens[i + 1];
          const nameTok = codeTokens[i + 2];
          const openTok = codeTokens[i + 3];
          if (
            isHclLabelToken(typeTok) &&
            isHclLabelToken(nameTok) &&
            openTok?.type === "punct" &&
            openTok.value === "{"
          ) {
            const closeIdx = findMatchingBrace(codeTokens, i + 3);
            if (closeIdx !== -1) {
              inspectProviderBackedBlock(
                codeTokens,
                tok,
                typeTok,
                nameTok,
                i + 3,
                closeIdx,
                relFile,
              );
              i = closeIdx + 1;
              continue;
            }
          }
        } else if (tok.type === "ident" && tok.value === "check") {
          const nameTok = codeTokens[i + 1];
          const openTok = codeTokens[i + 2];
          if (!isHclLabelToken(nameTok) || openTok?.type !== "punct" || openTok.value !== "{") {
            securityErrors.push(relFile + ":" + tok.line + ": malformed check block");
            i++;
            continue;
          }
          const closeIdx = findMatchingBrace(codeTokens, i + 2);
          if (closeIdx === -1) {
            securityErrors.push(relFile + ":" + tok.line + ": unterminated check block");
            i++;
            continue;
          }
          let j = i + 3;
          while (j < closeIdx) {
            const child = codeTokens[j];
            if (child.type === "ident" && child.value === "data") {
              const typeTok = codeTokens[j + 1];
              const dataNameTok = codeTokens[j + 2];
              const dataOpen = codeTokens[j + 3];
              if (
                isHclLabelToken(typeTok) &&
                isHclLabelToken(dataNameTok) &&
                dataOpen?.type === "punct" &&
                dataOpen.value === "{"
              ) {
                const dataClose = findMatchingBrace(codeTokens, j + 3);
                if (dataClose !== -1 && dataClose < closeIdx) {
                  inspectProviderBackedBlock(
                    codeTokens,
                    child,
                    typeTok,
                    dataNameTok,
                    j + 3,
                    dataClose,
                    relFile,
                  );
                  j = dataClose + 1;
                  continue;
                }
              }
              securityErrors.push(relFile + ":" + child.line + ": malformed check-scoped data block");
            }
            if (child.type === "punct" && child.value === "{") {
              const childClose = findMatchingBrace(codeTokens, j);
              if (childClose !== -1 && childClose < closeIdx) {
                j = childClose + 1;
                continue;
              }
            }
            j++;
          }
          i = closeIdx + 1;
          continue;
        } else if (tok.type === "ident" && tok.value === "module") {
          const nameTok = codeTokens[i + 1];
          const openTok = codeTokens[i + 2];
          if (isHclLabelToken(nameTok) && openTok?.type === "punct" && openTok.value === "{") {
            const closeIdx = findMatchingBrace(codeTokens, i + 2);
            if (closeIdx !== -1) {
              const srcAttr = getDirectStringAttr(codeTokens, i + 3, closeIdx, "source");
              if (!srcAttr.present || typeof srcAttr.value !== "string" || !srcAttr.value.trim()) {
                securityErrors.push(
                  `${relFile}:${tok.line}: module "${nameTok.value}" must declare a static string source`,
                );
              } else if (srcAttr.value.startsWith("./") || srcAttr.value.startsWith("../")) {
                localModuleSources.push({
                  source: srcAttr.value,
                  file: relFile,
                  line: srcAttr.line ?? tok.line,
                  name: nameTok.value,
                });
              } else if (!ALLOWED_OFFICIAL_REMOTE_MODULE_RE.test(srcAttr.value)) {
                securityErrors.push(
                  `${relFile}:${srcAttr.line ?? tok.line}: module "${nameTok.value}" uses disallowed remote source ${JSON.stringify(srcAttr.value)} (use a vendored local ./modules/... path or a pinned takos-inc/takoform-edge-modules tag/commit)`,
                );
              }
              i = closeIdx + 1;
              continue;
            }
          }
        }
        if (tok.type === "punct" && tok.value === "{") {
          const closeIdx = findMatchingBrace(codeTokens, i);
          if (closeIdx !== -1) {
            i = closeIdx + 1;
            continue;
          }
        }
        i++;
      }

      for (let k = 0; k < exprTokens.length; k++) {
        const tok = exprTokens[k];
        if (tok.type === "ident" && VOLATILE_HCL_FUNCTIONS.has(tok.value)) {
          const prev = exprTokens[k - 1];
          const next = exprTokens[k + 1];
          const precededByDot = prev?.type === "punct" && prev.value === ".";
          if (!precededByDot && next?.type === "punct" && next.value === "(") {
            volatileCalls.push({ file: relFile, line: tok.line, fn: tok.value });
          }
        }
      }
    }

    // Recursively inspect vendored local submodules for rotatable resources, volatile calls, & safety
    for (const modRef of localModuleSources) {
      const childAbs = path.resolve(realDir, modRef.source);
      if (realRootDir) {
        const relFromRoot = path.relative(realRootDir, childAbs).replaceAll("\\", "/");
        if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
          securityErrors.push(
            `${modRef.file}:${modRef.line}: local module "${modRef.name}" (${modRef.source}) escapes repository root`,
          );
          continue;
        }
        const safeMod = resolveSafePathInsideRoot(realRootDir, relFromRoot || ".", {
          expectedType: "dir",
        });
        if (!safeMod.ok) {
          const detail =
            safeMod.reason === "symlink"
              ? `traverses symlink at "${safeMod.symlinkAt}"`
              : safeMod.reason === "outside_root"
                ? "resolves outside repository root"
                : "does not exist or is not a directory";
          securityErrors.push(
            `${modRef.file}:${modRef.line}: local module "${modRef.name}" (${modRef.source}) ${detail}`,
          );
          continue;
        }
        const childPrefix = path.relative(realpathSync(moduleDir), safeMod.absPath).replaceAll("\\", "/");
        scanDirectory(safeMod.absPath, childPrefix, false);
      } else if (existsSync(childAbs) && statSync(childAbs).isDirectory()) {
        const childPrefix = path.relative(realpathSync(moduleDir), childAbs).replaceAll("\\", "/");
        scanDirectory(childAbs, childPrefix, false);
      } else {
        securityErrors.push(
          `${modRef.file}:${modRef.line}: local module "${modRef.name}" (${modRef.source}) does not exist or is not a directory`,
        );
      }
    }

    return fileNames.length;
  }

  const tfFileCount = scanDirectory(moduleDir, "", true);
  return {
    tfFileCount,
    outputs,
    variables,
    rotatableResources,
    volatileCalls,
    securityErrors,
    disallowedFiles,
  };
}

// ============================================================================
// Lightweight JS Tokenizer for Pure-Edge Worker Runtime Purity Check
// ============================================================================

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "new",
  "of",
  "yield",
  "await",
  "do",
  "else",
  "export",
  "default",
]);

const REGEX_PRECEDING_PUNCTS = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "?",
  "=",
  "!",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
]);

function canStartRegex(prevTok) {
  if (!prevTok) return true;
  if (prevTok.type === "punct") return REGEX_PRECEDING_PUNCTS.has(prevTok.value);
  if (prevTok.type === "ident") return REGEX_PRECEDING_KEYWORDS.has(prevTok.value);
  return false;
}

function tokenizeJs(source) {
  const tokens = [];
  const n = source.length;
  let i = 0;
  let line = 1;

  if (source.startsWith("#!")) {
    while (i < n && source[i] !== "\n") i++;
  }

  function scanTemplateLiteral() {
    const startLine = line;
    i++;
    let text = "";
    let hasExpr = false;
    while (i < n) {
      const ch = source[i];
      if (ch === "\n") {
        line++;
        text += ch;
        i++;
        continue;
      }
      if (ch === "\\") {
        const next = source[i + 1] ?? "";
        if (next === "\n") line++;
        text += next;
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        break;
      }
      if (ch === "$" && source[i + 1] === "{") {
        hasExpr = true;
        i += 2;
        scanBlockUntilCloseBrace();
        continue;
      }
      text += ch;
      i++;
    }
    tokens.push({
      type: hasExpr ? "template" : "string",
      value: text,
      line: startLine,
    });
  }

  function scanBlockUntilCloseBrace() {
    let depth = 0;
    while (i < n) {
      const ch = source[i];
      if (ch === "}" && depth === 0) {
        i++;
        return;
      }
      const prevLen = tokens.length;
      scanNextToken();
      if (tokens.length > prevLen) {
        const last = tokens[tokens.length - 1];
        if (last.type === "punct" && last.value === "{") depth++;
        else if (last.type === "punct" && last.value === "}") depth--;
      }
    }
  }

  function scanNextToken() {
    while (i < n) {
      const ch = source[i];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
        i++;
        continue;
      }
      if (ch === "\n") {
        line++;
        i++;
        continue;
      }
      if (ch === "/" && source[i + 1] === "/") {
        while (i < n && source[i] !== "\n") i++;
        continue;
      }
      if (ch === "/" && source[i + 1] === "*") {
        i += 2;
        while (i < n) {
          if (source[i] === "\n") line++;
          if (source[i] === "*" && source[i + 1] === "/") {
            i += 2;
            break;
          }
          i++;
        }
        continue;
      }
      if (ch === "/" && canStartRegex(tokens[tokens.length - 1])) {
        const startLine = line;
        i++;
        let inClass = false;
        while (i < n) {
          const c = source[i];
          if (c === "\\") {
            i += 2;
            continue;
          }
          if (c === "[") {
            inClass = true;
            i++;
            continue;
          }
          if (c === "]") {
            inClass = false;
            i++;
            continue;
          }
          if (c === "/" && !inClass) {
            i++;
            while (i < n && /[a-z]/iu.test(source[i])) i++;
            break;
          }
          if (c === "\n") {
            line++;
            i++;
            break;
          }
          i++;
        }
        tokens.push({ type: "regex", value: "", line: startLine });
        return;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        const startLine = line;
        i++;
        let val = "";
        while (i < n) {
          const c = source[i];
          if (c === "\n") {
            line++;
            i++;
            break;
          }
          if (c === "\\") {
            const next = source[i + 1] ?? "";
            if (next === "\n") line++;
            val += next;
            i += 2;
            continue;
          }
          if (c === quote) {
            i++;
            break;
          }
          val += c;
          i++;
        }
        tokens.push({ type: "string", value: val, line: startLine });
        return;
      }
      if (ch === "`") {
        scanTemplateLiteral();
        return;
      }
      if (/[A-Za-z_$]/u.test(ch)) {
        const start = i;
        i++;
        while (i < n && /[A-Za-z0-9_$]/u.test(source[i])) i++;
        tokens.push({ type: "ident", value: source.slice(start, i), line });
        return;
      }
      if (ch >= "0" && ch <= "9") {
        const start = i;
        while (i < n && /[0-9a-zA-Z._]/u.test(source[i])) i++;
        tokens.push({ type: "number", value: source.slice(start, i), line });
        return;
      }
      tokens.push({ type: "punct", value: ch, line });
      i++;
      return;
    }
  }

  while (i < n) {
    scanNextToken();
  }
  return tokens;
}

function isForbiddenRuntimeSpecifier(specifier) {
  return /^(?:node|bun):/iu.test(specifier);
}

function isPropertyAccess(tokens, idx) {
  const prev = tokens[idx - 1];
  return prev?.type === "punct" && prev.value === ".";
}

function isMethodDefinition(tokens, idx) {
  // e.g. `{ import(x) {} }` or `class C { import(x) {} }`
  const prev = tokens[idx - 1];
  const next = tokens[idx + 1];
  if (!next || next.type !== "punct" || next.value !== "(") return false;
  if (prev?.type === "punct" && (prev.value === "{" || prev.value === "," || prev.value === ";")) {
    // Scan past matching `)` and check if immediately followed by `{`
    let depth = 0;
    for (let j = idx + 1; j < tokens.length; j++) {
      if (tokens[j].type === "punct" && tokens[j].value === "(") depth++;
      else if (tokens[j].type === "punct" && tokens[j].value === ")") {
        depth--;
        if (depth === 0) {
          return tokens[j + 1]?.type === "punct" && tokens[j + 1].value === "{";
        }
      }
    }
  }
  return false;
}

export function findForbiddenWorkerImports(source) {
  const tokens = tokenizeJs(source);
  const violations = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const next = tokens[i + 1];

    // Dynamic import("node:...") or import("bun:...") — never property call obj.import(...) or method def
    if (
      tok.type === "ident" &&
      tok.value === "import" &&
      !isPropertyAccess(tokens, i) &&
      !isMethodDefinition(tokens, i) &&
      next?.type === "punct" &&
      next.value === "("
    ) {
      const arg = tokens[i + 2];
      if (arg?.type === "string" && isForbiddenRuntimeSpecifier(arg.value)) {
        violations.push({ line: tok.line, specifier: arg.value, kind: "dynamic import()" });
      }
      continue;
    }

    // Side-effect static import "node:..."
    if (
      tok.type === "ident" &&
      tok.value === "import" &&
      !isPropertyAccess(tokens, i) &&
      next?.type === "string" &&
      isForbiddenRuntimeSpecifier(next.value)
    ) {
      violations.push({ line: tok.line, specifier: next.value, kind: "static import" });
      continue;
    }

    // Static `import ... from "node:..."` or `export ... from "node:..."`
    if (
      tok.type === "ident" &&
      (tok.value === "import" || tok.value === "export") &&
      !isPropertyAccess(tokens, i)
    ) {
      let braceDepth = 0;
      for (let j = i + 1; j < tokens.length; j++) {
        const cur = tokens[j];
        if (cur.type === "punct" && cur.value === "{") {
          braceDepth++;
          continue;
        }
        if (cur.type === "punct" && cur.value === "}") {
          braceDepth--;
          continue;
        }
        if (braceDepth === 0) {
          if (cur.type === "punct" && cur.value === ";") break;
          if (cur.type === "ident" && cur.value === "from") {
            const spec = tokens[j + 1];
            if (spec?.type === "string" && isForbiddenRuntimeSpecifier(spec.value)) {
              violations.push({
                line: spec.line,
                specifier: spec.value,
                kind: `${tok.value} ... from`,
              });
            }
            break;
          }
          if (
            tok.value === "export" &&
            j === i + 1 &&
            cur.type === "ident" &&
            ["default", "const", "let", "var", "function", "async", "class"].includes(cur.value)
          ) {
            break;
          }
        }
      }
      continue;
    }

    // CommonJS require("node:...") / require("bun:...")
    if (
      tok.type === "ident" &&
      tok.value === "require" &&
      !isPropertyAccess(tokens, i) &&
      !isMethodDefinition(tokens, i) &&
      next?.type === "punct" &&
      next.value === "("
    ) {
      const arg = tokens[i + 2];
      if (arg?.type === "string" && isForbiddenRuntimeSpecifier(arg.value)) {
        violations.push({ line: tok.line, specifier: arg.value, kind: "require()" });
      }
      continue;
    }

    // process.getBuiltinModule("node:...") or globalThis.process.getBuiltinModule("node:...")
    if (
      tok.type === "ident" &&
      tok.value === "getBuiltinModule" &&
      tokens[i - 1]?.type === "punct" &&
      tokens[i - 1].value === "." &&
      tokens[i - 2]?.type === "ident" &&
      tokens[i - 2].value === "process" &&
      next?.type === "punct" &&
      next.value === "("
    ) {
      const arg = tokens[i + 2];
      if (arg?.type === "string" && isForbiddenRuntimeSpecifier(arg.value)) {
        violations.push({
          line: tok.line,
          specifier: arg.value,
          kind: "process.getBuiltinModule()",
        });
      }
    }
  }

  return violations;
}

// ============================================================================
// Bundle-Specific Manifest Validation (Edge Forms 1.0.0)
// ============================================================================

function readJsonFile(
  realRootDir,
  relPath,
  label,
  errors,
  { rejectBom = false, maxBytes = MAX_MANIFEST_BYTES } = {},
) {
  const safe = resolveSafePathInsideRoot(realRootDir, relPath, { expectedType: "file" });
  if (!safe.ok) {
    if (safe.reason === "missing") {
      errors.push(`Missing required file: ${label}`);
    } else if (safe.reason === "symlink") {
      errors.push(`${label} must not be a symlink or traverse a symlink (${safe.symlinkAt})`);
    } else if (safe.reason === "outside_root") {
      errors.push(`${label} resolves outside repository root`);
    } else if (safe.reason === "not_file") {
      errors.push(`${label} must be a regular file`);
    } else {
      errors.push(`Cannot read ${label}: ${safe.message ?? safe.reason}`);
    }
    return null;
  }
  if (safe.stat.size > maxBytes) {
    errors.push(`${label} exceeds ${maxBytes}-byte cap (${safe.stat.size} > ${maxBytes} bytes)`);
    return null;
  }
  let buf;
  try {
    buf = readFileSync(safe.absPath);
  } catch (err) {
    errors.push(`Cannot read ${label}: ${err.message}`);
    return null;
  }
  if (rejectBom && hasUtf8Bom(buf)) {
    errors.push(`${label} must not contain a leading UTF-8 BOM`);
    return null;
  }
  let raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    errors.push(`${label} is not valid UTF-8`);
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      errors.push(`${label} must contain a JSON object`);
      return null;
    }
    return { parsed, bytes: buf };
  } catch (err) {
    errors.push(`${label} is not valid JSON: ${err.message}`);
    return null;
  }
}

function checkBundleDirCaps(dirPath, label, errors) {
  const symlinks = [];
  const files = walkDirectoryNoSymlinks(dirPath, "", symlinks);
  for (const s of symlinks) {
    errors.push(`${label}/${s}: symlinks are not allowed in artifact bundles`);
  }
  if (files.length > MAX_BUNDLE_FILES) {
    errors.push(`${label} exceeds ${MAX_BUNDLE_FILES}-file cap (found ${files.length} files)`);
  }
  let totalBytes = 0;
  for (const file of files) {
    totalBytes += file.size;
    if (file.size > MAX_BUNDLE_FILE_BYTES) {
      errors.push(
        `${label}/${file.rel} exceeds 16 MiB per-file cap (${file.size} > ${MAX_BUNDLE_FILE_BYTES} bytes)`,
      );
    }
  }
  if (totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
    errors.push(
      `${label} exceeds 128 MiB total cap (${totalBytes} > ${MAX_BUNDLE_TOTAL_BYTES} bytes)`,
    );
  }
  return { files, totalBytes };
}

function checkManifestFile(realRootDir, relArtifactsDir, manifestName, allowLocal, errors) {
  const relManifestPath = `${relArtifactsDir}/${manifestName}`;
  const safeManifest = resolveSafePathInsideRoot(realRootDir, relManifestPath, {
    expectedType: "file",
  });
  if (!safeManifest.ok) {
    if (safeManifest.reason === "symlink") {
      errors.push(
        `Manifest ${manifestName} must not be a symlink or traverse a symlink (${safeManifest.symlinkAt})`,
      );
    } else if (safeManifest.reason === "outside_root") {
      errors.push(`Manifest ${manifestName} resolves outside repository root`);
    } else if (safeManifest.reason === "not_file") {
      errors.push(`Manifest ${manifestName} must be a regular file`);
    } else {
      errors.push(`Cannot read manifest ${manifestName}: ${safeManifest.message ?? safeManifest.reason}`);
    }
    return null;
  }
  if (safeManifest.stat.size > MAX_MANIFEST_BYTES) {
    errors.push(
      `Manifest ${manifestName} exceeds 1 MiB cap (${safeManifest.stat.size} > ${MAX_MANIFEST_BYTES} bytes)`,
    );
    return null;
  }
  const loaded = readJsonFile(realRootDir, relManifestPath, manifestName, errors, {
    rejectBom: true,
    maxBytes: MAX_MANIFEST_BYTES,
  });
  if (!loaded) return null;
  const { parsed: manifest, bytes: manifestBytes } = loaded;
  const manifestSha256 = sha256Buffer(manifestBytes);

  // Enforce closed top-level object shape per Edge Forms 1.0.0 bundle specs
  const allowedTopKeys =
    manifestName === "worker-manifest.json" ? new Set(["entrypoint", "files"]) : new Set(["files"]);
  for (const key of Object.keys(manifest)) {
    if (!allowedTopKeys.has(key)) {
      errors.push(`Manifest ${manifestName} has unexpected top-level field "${key}"`);
    }
  }

  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    errors.push(`Manifest ${manifestName} must contain a non-empty "files" array`);
    return manifestSha256;
  }
  if (manifest.files.length > MAX_BUNDLE_FILES) {
    errors.push(
      `Manifest ${manifestName} exceeds ${MAX_BUNDLE_FILES}-file cap (found ${manifest.files.length})`,
    );
  }

  const seenPaths = new Map(); // path -> mediaType
  let totalLocalBytes = 0;
  const maxEntriesToInspect = Math.min(manifest.files.length, MAX_BUNDLE_FILES);

  for (let idx = 0; idx < maxEntriesToInspect; idx++) {
    const entry = manifest.files[idx];
    const prefix = `${manifestName}.files[${idx}]`;
    if (!isPlainObject(entry)) {
      errors.push(`${prefix} must be a JSON object`);
      continue;
    }

    // Closed file-entry object check: path, url, sha256, mediaType
    for (const key of Object.keys(entry)) {
      if (!["path", "url", "sha256", "mediaType"].includes(key)) {
        errors.push(`${prefix} has unexpected field "${key}"`);
      }
    }

    const relPath = normalizeManifestPath(entry.path);
    if (!relPath) {
      errors.push(
        `${prefix}.path must be a safe literal POSIX path <= 1024 UTF-8 bytes (got ${JSON.stringify(entry.path)})`,
      );
    } else if (seenPaths.has(relPath)) {
      errors.push(`${prefix}.path is duplicated: "${relPath}"`);
    }

    // Bundle-specific mediaType validation
    if (typeof entry.mediaType !== "string" || entry.mediaType.length === 0) {
      errors.push(`${prefix}.mediaType is required`);
    } else if (manifestName === "worker-manifest.json") {
      if (!WORKER_BUNDLE_MEDIA_TYPES.has(entry.mediaType)) {
        errors.push(
          `${prefix}.mediaType "${entry.mediaType}" is not in WorkerBundle/1.0.0 allowed set (${[...WORKER_BUNDLE_MEDIA_TYPES].join(", ")})`,
        );
      }
    } else if (manifestName === "schema-manifest.json") {
      if (entry.mediaType !== "application/sql") {
        errors.push(
          `${prefix}.mediaType must be "application/sql" for SQLiteMigrationSet/1.0.0 (got ${JSON.stringify(entry.mediaType)})`,
        );
      }
    } else if (manifestName === "assets-manifest.json") {
      if (
        entry.mediaType.length > 255 ||
        !PARAMETERLESS_MEDIA_TYPE_RE.test(entry.mediaType)
      ) {
        errors.push(
          `${prefix}.mediaType must be a parameterless RFC 9110 type/subtype <= 255 ASCII chars (got ${JSON.stringify(entry.mediaType)})`,
        );
      }
    }

    if (relPath && !seenPaths.has(relPath)) {
      seenPaths.set(relPath, entry.mediaType);
    }

    if (typeof entry.sha256 !== "string" || !SHA256_HEX_RE.test(entry.sha256)) {
      errors.push(
        `${prefix}.sha256 must be a 64-character lowercase hex SHA-256 digest (got ${JSON.stringify(entry.sha256)})`,
      );
    }

    if (typeof entry.url !== "string" || entry.url.trim().length === 0) {
      errors.push(`${prefix}.url must be a non-empty string`);
    } else if (!allowLocal) {
      const urlCheck = isValidPinnedRawGithubUrl(entry.url);
      if (!urlCheck.ok) {
        errors.push(
          `${prefix}.url ${urlCheck.reason} (got ${JSON.stringify(entry.url)}; pass --allow-local during pre-pin dev)`,
        );
      }
    }

    // Cross-check digest, encoding, and size against local staged payload when present
    if (relPath) {
      let localPayloadRel = null;
      if (manifestName === "worker-manifest.json") {
        localPayloadRel = `${relArtifactsDir}/worker/${relPath}`;
      } else if (manifestName === "assets-manifest.json") {
        localPayloadRel = `${relArtifactsDir}/assets/${relPath}`;
      } else if (manifestName === "schema-manifest.json") {
        const stripped = relPath.startsWith("migrations/")
          ? relPath.slice("migrations/".length)
          : relPath;
        localPayloadRel = `${relArtifactsDir}/migrations/${stripped}`;
      }
      if (localPayloadRel) {
        const safePayload = resolveSafePathInsideRoot(realRootDir, localPayloadRel, {
          expectedType: "file",
        });
        if (!safePayload.ok) {
          if (safePayload.reason === "symlink") {
            errors.push(
              `${prefix}: local staged file "${relPath}" must not be a symlink or traverse a symlink (${safePayload.symlinkAt})`,
            );
          } else if (safePayload.reason === "outside_root") {
            errors.push(
              `${prefix}: local staged file "${relPath}" resolves outside repository root`,
            );
          }
        } else {
          totalLocalBytes += safePayload.stat.size;
          if (safePayload.stat.size > MAX_BUNDLE_FILE_BYTES) {
            errors.push(
              `${prefix}: local staged file "${relPath}" exceeds 16 MiB per-file cap (${safePayload.stat.size} > ${MAX_BUNDLE_FILE_BYTES} bytes)`,
            );
          } else {
            const payloadBuf = readFileSync(safePayload.absPath);
            if (typeof entry.sha256 === "string" && SHA256_HEX_RE.test(entry.sha256)) {
              const actualDigest = sha256Buffer(payloadBuf);
              if (actualDigest !== entry.sha256) {
                errors.push(
                  `${prefix}.sha256 mismatch for local file "${relPath}": manifest has ${entry.sha256}, file on disk has ${actualDigest}`,
                );
              }
            }
            // Strict UTF-8 without BOM required for Worker JS/text and SQL migrations
            if (
              (manifestName === "worker-manifest.json" &&
                (entry.mediaType === "application/javascript+module" ||
                  entry.mediaType === "text/plain")) ||
              manifestName === "schema-manifest.json"
            ) {
              if (!isValidStrictUtf8NoBom(payloadBuf)) {
                errors.push(
                  `${prefix}: local file "${relPath}" must be valid UTF-8 with no leading BOM`,
                );
              }
            }
          }
        }
      }
    }
  }

  if (totalLocalBytes > MAX_BUNDLE_TOTAL_BYTES) {
    errors.push(
      `Manifest ${manifestName} referenced local files exceed 128 MiB total cap (${totalLocalBytes} bytes)`,
    );
  }

  if (manifestName === "worker-manifest.json") {
    const ep = normalizeManifestPath(manifest.entrypoint);
    if (!ep) {
      errors.push(`Manifest ${manifestName} must specify a valid "entrypoint" string`);
    } else if (!seenPaths.has(ep)) {
      errors.push(`Manifest ${manifestName} entrypoint "${ep}" is not listed in files[]`);
    } else if (seenPaths.get(ep) !== "application/javascript+module") {
      errors.push(
        `Manifest ${manifestName} entrypoint "${ep}" must have mediaType "application/javascript+module" (got ${JSON.stringify(seenPaths.get(ep))})`,
      );
    }
  }

  return manifestSha256;
}

// ============================================================================
// OpenTofu CLI Checks (Read-Only, Provider-Allowlisted, Env-Scrubbed)
// ============================================================================

function buildSandboxedTofuEnv({ tmpDataDir, tmpHomeDir, tmpWorkDir, cliConfigPath }) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: tmpHomeDir,
    TMPDIR: tmpWorkDir,
    TF_DATA_DIR: tmpDataDir,
    TF_CLI_CONFIG_FILE: cliConfigPath,
    TF_IN_AUTOMATION: "1",
    CHECKPOINT_DISABLE: "1",
  };
  if (process.platform === "win32") {
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    if (process.env.ComSpec) env.ComSpec = process.env.ComSpec;
    env.USERPROFILE = tmpHomeDir;
    env.TEMP = tmpWorkDir;
    env.TMP = tmpWorkDir;
  }
  for (const key of [
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function runTofuChecks(moduleDir, canRunTofu, skipReason, errors) {
  if (!canRunTofu) {
    errors.push(
      `Skipping "tofu fmt" / "tofu init" / "tofu validate" because ${skipReason} (verification never runs OpenTofu on unsafe or unverified configurations)`,
    );
    return;
  }

  const tmpRootDir = mkdtempSync(path.join(os.tmpdir(), "verify-edge-app-tofu-"));
  const tmpDataDir = path.join(tmpRootDir, "data");
  const tmpHomeDir = path.join(tmpRootDir, "home");
  const tmpWorkDir = path.join(tmpRootDir, "tmp");
  const cliConfigPath = path.join(tmpRootDir, "tofu.tfrc");
  mkdirSync(tmpDataDir, { recursive: true });
  mkdirSync(tmpHomeDir, { recursive: true });
  mkdirSync(tmpWorkDir, { recursive: true });
  writeFileSync(
    cliConfigPath,
    `provider_installation {\n  direct {\n    include = ["${ALLOWED_OPENTOFU_PROVIDER}"]\n  }\n}\n`,
    "utf8",
  );
  const env = buildSandboxedTofuEnv({ tmpDataDir, tmpHomeDir, tmpWorkDir, cliConfigPath });

  try {
    const fmtRes = spawnSync("tofu", ["fmt", "-check", "-recursive"], {
      cwd: moduleDir,
      env,
      encoding: "utf8",
    });
    if (fmtRes.error) {
      errors.push(`Failed to run "tofu fmt -check -recursive": ${fmtRes.error.message}`);
      return;
    }
    if (fmtRes.status !== 0) {
      const detail = (fmtRes.stdout || fmtRes.stderr || "").trim();
      errors.push(
        `"tofu fmt -check -recursive" failed in ${moduleDir}${detail ? `: ${detail}` : ""}`,
      );
    }

    const initArgs = ["init", "-backend=false", "-input=false", "-lockfile=readonly"];
    const initRes = spawnSync("tofu", initArgs, {
      cwd: moduleDir,
      env,
      encoding: "utf8",
    });
    if (initRes.error) {
      errors.push(`Failed to run "tofu init": ${initRes.error.message}`);
      return;
    }
    if (initRes.status !== 0) {
      const detail = (initRes.stderr || initRes.stdout || "").trim();
      errors.push(`"tofu ${initArgs.join(" ")}" failed:\n${detail}`);
      return;
    }

    const valRes = spawnSync("tofu", ["validate"], {
      cwd: moduleDir,
      env,
      encoding: "utf8",
    });
    if (valRes.error) {
      errors.push(`Failed to run "tofu validate": ${valRes.error.message}`);
      return;
    }
    if (valRes.status !== 0) {
      const detail = (valRes.stderr || valRes.stdout || "").trim();
      errors.push(`"tofu validate" failed:\n${detail}`);
    }
  } finally {
    rmSync(tmpRootDir, { recursive: true, force: true });
  }
}

// ============================================================================
// Main Verifier
// ============================================================================

export function verifyEdgeApp(options = {}) {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const allowLocal = Boolean(options.allowLocal ?? options.allowUnpinned ?? false);
  const requirePinned = Boolean(options.requirePinned ?? false);
  const runTofuValidate = Boolean(options.runTofuValidate ?? false);

  const errors = [];
  const checks = [];

  if (allowLocal && requirePinned) {
    return {
      ok: false,
      rootDir,
      modulePath: options.modulePath ?? "deploy/takoform-edge-v1",
      checks,
      errors: ["Cannot combine --allow-local/--allow-unpinned with --require-pinned"],
    };
  }

  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    return {
      ok: false,
      rootDir,
      modulePath: options.modulePath ?? "deploy/takoform-edge-v1",
      checks,
      errors: [`Target directory does not exist or is not a directory: ${rootDir}`],
    };
  }
  const realRootDir = realpathSync(rootDir);

  // 1. Read .well-known/takosumi.json and .well-known/tcs.json (confined inside realRootDir, no symlinks)
  const takosumiLoaded = readJsonFile(
    realRootDir,
    ".well-known/takosumi.json",
    ".well-known/takosumi.json",
    errors,
  );
  const takosumiJson = takosumiLoaded?.parsed ?? null;

  const tcsLoaded = readJsonFile(
    realRootDir,
    ".well-known/tcs.json",
    ".well-known/tcs.json",
    errors,
  );
  const tcsJson = tcsLoaded?.parsed ?? null;

  const rawModulePath =
    options.modulePath ||
    (typeof tcsJson?.modulePath === "string" && tcsJson.modulePath.trim()
      ? tcsJson.modulePath.trim()
      : "deploy/takoform-edge-v1");
  const modulePath = normalizeModulePath(rawModulePath);
  if (!modulePath) {
    errors.push(`Invalid modulePath: ${JSON.stringify(rawModulePath)}`);
  }

  const effectiveModulePath = modulePath ?? "deploy/takoform-edge-v1";

  // 2. Validate .well-known/tcs.json
  if (tcsJson) {
    const startErrCount = errors.length;
    if (tcsJson.schemaVersion !== "tcs.repo/v1") {
      errors.push(
        `.well-known/tcs.json: schemaVersion must be "tcs.repo/v1" (got ${JSON.stringify(tcsJson.schemaVersion)})`,
      );
    }
    if (typeof tcsJson.id !== "string" || !APP_ID_RE.test(tcsJson.id)) {
      errors.push(
        `.well-known/tcs.json: id must match ${APP_ID_RE} (got ${JSON.stringify(tcsJson.id)})`,
      );
    }
    const tcsModulePath = normalizeModulePath(tcsJson.modulePath);
    if (!tcsModulePath) {
      errors.push(
        `.well-known/tcs.json: modulePath must be "." or a valid repo-relative path (got ${JSON.stringify(tcsJson.modulePath)})`,
      );
    } else if (modulePath && tcsModulePath !== modulePath) {
      errors.push(
        `.well-known/tcs.json: modulePath "${tcsModulePath}" does not match expected "${modulePath}"`,
      );
    }
    if (tcsJson.provider !== "edge") {
      errors.push(
        `.well-known/tcs.json: provider must be "edge" (got ${JSON.stringify(tcsJson.provider)})`,
      );
    }
    for (const field of ["name", "description"]) {
      const val = tcsJson[field];
      if (
        !isPlainObject(val) ||
        typeof val.en !== "string" ||
        val.en.trim().length === 0 ||
        typeof val.ja !== "string" ||
        val.ja.trim().length === 0
      ) {
        errors.push(
          `.well-known/tcs.json: "${field}" must be a bilingual object with non-empty "en" and "ja" strings`,
        );
      }
    }

    // Validate local iconUrl (walking every path component with lstatSync)
    const iconRel = normalizeRepoRelativePath(tcsJson.iconUrl);
    if (!iconRel) {
      errors.push(
        `.well-known/tcs.json: iconUrl must be a safe repository-relative local file path (got ${JSON.stringify(tcsJson.iconUrl)})`,
      );
    } else {
      const safeIcon = resolveSafePathInsideRoot(realRootDir, iconRel, { expectedType: "file" });
      if (!safeIcon.ok) {
        if (safeIcon.reason === "missing") {
          errors.push(`.well-known/tcs.json: iconUrl file does not exist: ${iconRel}`);
        } else if (safeIcon.reason === "symlink") {
          errors.push(
            `.well-known/tcs.json: iconUrl must not be a symlink or traverse a symlink (${safeIcon.symlinkAt}): ${iconRel}`,
          );
        } else if (safeIcon.reason === "outside_root") {
          errors.push(`.well-known/tcs.json: iconUrl resolves outside repository root: ${iconRel}`);
        } else {
          errors.push(`.well-known/tcs.json: iconUrl must be a regular file: ${iconRel}`);
        }
      } else if (safeIcon.stat.size > MAX_ICON_BYTES) {
        errors.push(
          `.well-known/tcs.json: iconUrl "${iconRel}" exceeds 512 KiB cap (${safeIcon.stat.size} > ${MAX_ICON_BYTES} bytes)`,
        );
      } else {
        const iconBytes = new Uint8Array(readFileSync(safeIcon.absPath));
        const iconCheck = validateIconBytes(path.extname(iconRel), iconBytes);
        if (!iconCheck.ok) {
          errors.push(`.well-known/tcs.json: iconUrl "${iconRel}": ${iconCheck.reason}`);
        }
      }
    }

    if (errors.length === startErrCount) {
      checks.push(".well-known/tcs.json & icon safety");
    }
  }

  // 3. Analyze OpenTofu module directory (confined inside realRootDir, zero symlinks)
  let tfAnalysis = null;
  let hasValidLockfile = false;
  const safeModuleDir = resolveSafePathInsideRoot(realRootDir, effectiveModulePath, {
    expectedType: "dir",
  });
  if (!safeModuleDir.ok) {
    if (safeModuleDir.reason === "symlink") {
      errors.push(
        `OpenTofu module directory "${effectiveModulePath}" must not be a symlink or traverse a symlink (${safeModuleDir.symlinkAt})`,
      );
    } else if (safeModuleDir.reason === "outside_root") {
      errors.push(`OpenTofu module directory "${effectiveModulePath}" resolves outside repository root`);
    } else {
      errors.push(`OpenTofu module directory not found: ${effectiveModulePath}`);
    }
  } else {
    const moduleDir = safeModuleDir.absPath;
    const startErrCount = errors.length;
    const relLockPath =
      effectiveModulePath === "." ? ".terraform.lock.hcl" : `${effectiveModulePath}/.terraform.lock.hcl`;
    const safeLock = resolveSafePathInsideRoot(realRootDir, relLockPath, {
      expectedType: "file",
    });
    if (!safeLock.ok) {
      if (safeLock.reason === "missing") {
        errors.push(`Missing required OpenTofu lockfile: ${relLockPath}`);
      } else if (safeLock.reason === "symlink") {
        errors.push(`${relLockPath} must not be a symlink or traverse a symlink (${safeLock.symlinkAt})`);
      } else if (safeLock.reason === "outside_root") {
        errors.push(`${relLockPath} resolves outside repository root`);
      } else {
        errors.push(`${relLockPath} must be a regular file`);
      }
    } else if (safeLock.stat.size > MAX_MANIFEST_BYTES) {
      errors.push(
        `${relLockPath} exceeds 1 MiB cap (${safeLock.stat.size} > ${MAX_MANIFEST_BYTES} bytes)`,
      );
    } else {
      const lockContent = readFileSync(safeLock.absPath, "utf8");
      const lockValidation = validateLockfileContent(lockContent);
      if (!lockValidation.ok) {
        for (const lockErr of lockValidation.errors) {
          errors.push(`${relLockPath} ${lockErr}`);
        }
      } else {
        hasValidLockfile = true;
      }
    }

    tfAnalysis = analyzeTfFiles(moduleDir, realRootDir);
    if (tfAnalysis.tfFileCount === 0) {
      errors.push(`No .tf or .tofu files found in ${effectiveModulePath}`);
    }
    for (const secErr of tfAnalysis.securityErrors) {
      errors.push(`${effectiveModulePath}/${secErr}`);
    }
    for (const res of tfAnalysis.rotatableResources) {
      if (!res.hasCreateBeforeDestroy) {
        errors.push(
          `${effectiveModulePath}/${res.file}:${res.line}: rotatable resource ${res.type}.${res.name} is missing lifecycle { create_before_destroy = true }`,
        );
      }
    }
    for (const call of tfAnalysis.volatileCalls) {
      errors.push(
        `${effectiveModulePath}/${call.file}:${call.line}: forbidden volatile HCL function "${call.fn}()"`,
      );
    }

    if (errors.length === startErrCount) {
      checks.push(`${effectiveModulePath} HCL invariants & lockfile`);
    }

    if (runTofuValidate) {
      const tofuErrStart = errors.length;
      const moduleTreeSymlinks = [];
      walkDirectoryNoSymlinks(moduleDir, "", moduleTreeSymlinks);
      for (const s of moduleTreeSymlinks) {
        errors.push(`${effectiveModulePath}/${s}: symlinks are not allowed inside OpenTofu module tree`);
      }

      const skipReasons = [];
      if (!hasValidLockfile) skipReasons.push(`${relLockPath} is missing or invalid`);
      if (tfAnalysis.tfFileCount === 0) skipReasons.push("no valid .tf/.tofu files were found");
      if (tfAnalysis.securityErrors.length > 0) {
        skipReasons.push("OpenTofu safety checks failed (disallowed files, providers, modules, or symlinks)");
      }
      if (moduleTreeSymlinks.length > 0) {
        skipReasons.push("symlinks exist inside the OpenTofu module directory");
      }
      if (tcsJson && tcsJson.provider !== "edge") {
        skipReasons.push('.well-known/tcs.json provider is not "edge"');
      }

      runTofuChecks(moduleDir, skipReasons.length === 0, skipReasons.join("; "), errors);
      if (errors.length === tofuErrStart) {
        checks.push(`${effectiveModulePath} tofu fmt & validate`);
      }
    }
  }

  // 4. Validate .well-known/takosumi.json (v2.6 contract + output/input cross-checks)
  if (takosumiJson) {
    const startErrCount = errors.length;
    if (takosumiJson.apiVersion !== "takosumi.com/v2.6") {
      errors.push(
        `.well-known/takosumi.json: apiVersion must be "takosumi.com/v2.6" (got ${JSON.stringify(takosumiJson.apiVersion)})`,
      );
    }
    if (takosumiJson.kind !== "Repository") {
      errors.push(
        `.well-known/takosumi.json: kind must be "Repository" (got ${JSON.stringify(takosumiJson.kind)})`,
      );
    }
    const modulesObj = takosumiJson.install?.modules;
    if (!isPlainObject(modulesObj)) {
      errors.push(`.well-known/takosumi.json: install.modules must be an object`);
    } else if (!isPlainObject(modulesObj[effectiveModulePath])) {
      errors.push(
        `.well-known/takosumi.json: install.modules is missing declared modulePath "${effectiveModulePath}"`,
      );
    } else {
      const modDecl = modulesObj[effectiveModulePath];

      if (modDecl.inputs !== undefined) {
        if (!Array.isArray(modDecl.inputs)) {
          errors.push(
            `.well-known/takosumi.json: install.modules["${effectiveModulePath}"].inputs must be an array`,
          );
        } else {
          const seenInputNames = new Set();
          for (let idx = 0; idx < modDecl.inputs.length; idx++) {
            const inp = modDecl.inputs[idx];
            if (!isPlainObject(inp) || typeof inp.name !== "string" || !inp.name.trim()) {
              errors.push(`.well-known/takosumi.json: inputs[${idx}].name must be a non-empty string`);
              continue;
            }
            if (seenInputNames.has(inp.name)) {
              errors.push(`.well-known/takosumi.json: duplicate input name "${inp.name}"`);
            }
            seenInputNames.add(inp.name);

            if (
              !isPlainObject(inp.source) ||
              typeof inp.source.kind !== "string" ||
              !TAKOSUMI_VALID_INPUT_SOURCE_KINDS.has(inp.source.kind)
            ) {
              errors.push(
                `.well-known/takosumi.json: inputs[${idx}] ("${inp.name}") has invalid source.kind`,
              );
            }
            if (typeof inp.type !== "string" || !TAKOSUMI_VALID_INPUT_TYPES.has(inp.type)) {
              errors.push(
                `.well-known/takosumi.json: inputs[${idx}] ("${inp.name}") has invalid type ${JSON.stringify(inp.type)}`,
              );
            }
            if (
              !isPlainObject(inp.label) ||
              (typeof inp.label.en !== "string" && typeof inp.label.ja !== "string")
            ) {
              errors.push(
                `.well-known/takosumi.json: inputs[${idx}] ("${inp.name}") must include localized label`,
              );
            }
            if (tfAnalysis && !tfAnalysis.variables.has(inp.name)) {
              errors.push(
                `.well-known/takosumi.json: input "${inp.name}" is not declared as a variable in ${effectiveModulePath}`,
              );
            }
          }
        }
      }

      if (modDecl.requires !== undefined) {
        if (!Array.isArray(modDecl.requires)) {
          errors.push(`.well-known/takosumi.json: requires must be an array`);
        } else if (tfAnalysis) {
          for (let idx = 0; idx < modDecl.requires.length; idx++) {
            const req = modDecl.requires[idx];
            if (isPlainObject(req) && typeof req.originOutput === "string") {
              const out = tfAnalysis.outputs.get(req.originOutput);
              if (!out) {
                errors.push(
                  `.well-known/takosumi.json: requires[${idx}].originOutput "${req.originOutput}" is not declared as an output in ${effectiveModulePath}`,
                );
              } else if (out.sensitive || out.ephemeral) {
                errors.push(
                  `.well-known/takosumi.json: requires[${idx}].originOutput "${req.originOutput}" must not be sensitive or ephemeral`,
                );
              }
            }
          }
        }
      }

      if (modDecl.interfaces !== undefined) {
        if (!Array.isArray(modDecl.interfaces)) {
          errors.push(
            `.well-known/takosumi.json: install.modules["${effectiveModulePath}"].interfaces must be an array`,
          );
        } else {
          const seenInterfaceKeys = new Set();
          for (let idx = 0; idx < modDecl.interfaces.length; idx++) {
            const iface = modDecl.interfaces[idx];
            if (!isPlainObject(iface)) {
              errors.push(`.well-known/takosumi.json: interfaces[${idx}] must be an object`);
              continue;
            }
            if (typeof iface.key !== "string" || !iface.key.trim()) {
              errors.push(`.well-known/takosumi.json: interfaces[${idx}].key must be a non-empty string`);
            } else if (seenInterfaceKeys.has(iface.key)) {
              errors.push(`.well-known/takosumi.json: duplicate interface key "${iface.key}"`);
            } else {
              seenInterfaceKeys.add(iface.key);
            }
            if (
              !isPlainObject(iface.spec) ||
              typeof iface.spec.type !== "string" ||
              typeof iface.spec.version !== "string"
            ) {
              errors.push(
                `.well-known/takosumi.json: interface "${iface.key ?? idx}" must declare spec.type and spec.version`,
              );
              continue;
            }
            const specInputs = iface.spec.inputs;
            if (!isPlainObject(specInputs)) continue;
            for (const [inputKey, binding] of Object.entries(specInputs)) {
              if (!isPlainObject(binding)) continue;
              if (binding.source === "output" || typeof binding.outputName === "string") {
                const outputName = binding.outputName;
                if (typeof outputName !== "string" || outputName.trim().length === 0) {
                  errors.push(
                    `.well-known/takosumi.json: interfaces[${idx}].spec.inputs.${inputKey}.outputName must be a non-empty string`,
                  );
                  continue;
                }
                if (tfAnalysis) {
                  const out = tfAnalysis.outputs.get(outputName);
                  if (!out) {
                    errors.push(
                      `.well-known/takosumi.json: interface "${iface.key ?? idx}" references undeclared output "${outputName}" (not found in ${effectiveModulePath})`,
                    );
                  } else if (out.sensitive) {
                    errors.push(
                      `.well-known/takosumi.json: interface "${iface.key ?? idx}" references sensitive output "${outputName}" (${effectiveModulePath}/${out.file}:${out.line})`,
                    );
                  } else if (out.ephemeral) {
                    errors.push(
                      `.well-known/takosumi.json: interface "${iface.key ?? idx}" references ephemeral output "${outputName}" (${effectiveModulePath}/${out.file}:${out.line})`,
                    );
                  }
                }
              }
            }
          }
        }
      }
    }

    if (errors.length === startErrCount) {
      checks.push(".well-known/takosumi.json contract & outputs");
    }
  }

  // 5. Artifact caps, Worker purity, bundle-specific manifests, and pin consistency
  const relArtifactsDir =
    effectiveModulePath === "." ? "artifacts" : `${effectiveModulePath}/artifacts`;
  const manifestDigests = new Map(); // manifestName -> sha256

  if (safeModuleDir.ok) {
    const safeArtifactsDir = resolveSafePathInsideRoot(realRootDir, relArtifactsDir, {
      expectedType: "dir",
    });
    if (!safeArtifactsDir.ok) {
      if (safeArtifactsDir.reason === "symlink") {
        errors.push(
          `${relArtifactsDir} must not be a symlink or traverse a symlink (${safeArtifactsDir.symlinkAt})`,
        );
      } else if (safeArtifactsDir.reason === "outside_root") {
        errors.push(`${relArtifactsDir} resolves outside repository root`);
      }
    } else {
      const artifactsDir = safeArtifactsDir.absPath;

      // 5a. Static assets caps
      const safeAssetsDir = resolveSafePathInsideRoot(realRootDir, `${relArtifactsDir}/assets`, {
        expectedType: "dir",
      });
      if (!safeAssetsDir.ok) {
        if (safeAssetsDir.reason === "symlink") {
          errors.push(
            `artifacts/assets must not be a symlink or traverse a symlink (${safeAssetsDir.symlinkAt})`,
          );
        } else if (safeAssetsDir.reason === "outside_root") {
          errors.push("artifacts/assets resolves outside repository root");
        }
      } else {
        const startErrCount = errors.length;
        const { files, totalBytes } = checkBundleDirCaps(
          safeAssetsDir.absPath,
          "artifacts/assets",
          errors,
        );
        if (errors.length === startErrCount) {
          checks.push(`artifacts/assets caps (${files.length} files, ${totalBytes} bytes)`);
        }
      }

      // 5b. Worker caps & purity (zero node:* or bun:* imports)
      const safeWorkerDir = resolveSafePathInsideRoot(realRootDir, `${relArtifactsDir}/worker`, {
        expectedType: "dir",
      });
      if (!safeWorkerDir.ok) {
        if (safeWorkerDir.reason === "symlink") {
          errors.push(
            `artifacts/worker must not be a symlink or traverse a symlink (${safeWorkerDir.symlinkAt})`,
          );
        } else if (safeWorkerDir.reason === "outside_root") {
          errors.push("artifacts/worker resolves outside repository root");
        }
      } else {
        const startErrCount = errors.length;
        const { files } = checkBundleDirCaps(safeWorkerDir.absPath, "artifacts/worker", errors);
        let checkedScripts = 0;
        for (const file of files) {
          if (!WORKER_SCRIPT_EXTS.has(path.extname(file.rel).toLowerCase())) continue;
          if (file.size > MAX_BUNDLE_FILE_BYTES) continue;
          checkedScripts++;
          const source = readFileSync(file.abs, "utf8");
          const violations = findForbiddenWorkerImports(source);
          for (const v of violations) {
            errors.push(
              `artifacts/worker/${file.rel}:${v.line}: forbidden runtime import "${v.specifier}" (${v.kind}); Edge Workers must use pure Web Standards only`,
            );
          }
        }
        if (errors.length === startErrCount) {
          checks.push(`artifacts/worker purity (${checkedScripts} script(s))`);
        }
      }

      // 5c. Migrations dir caps
      const safeMigrationsDir = resolveSafePathInsideRoot(
        realRootDir,
        `${relArtifactsDir}/migrations`,
        { expectedType: "dir" },
      );
      if (!safeMigrationsDir.ok) {
        if (safeMigrationsDir.reason === "symlink") {
          errors.push(
            `artifacts/migrations must not be a symlink or traverse a symlink (${safeMigrationsDir.symlinkAt})`,
          );
        } else if (safeMigrationsDir.reason === "outside_root") {
          errors.push("artifacts/migrations resolves outside repository root");
        }
      } else {
        checkBundleDirCaps(safeMigrationsDir.absPath, "artifacts/migrations", errors);
      }

      // 5d. Staged payloads without manifests (strict mode)
      if (!allowLocal) {
        for (const { manifestName, subdir } of MANIFEST_BINDINGS) {
          const safeSub = resolveSafePathInsideRoot(
            realRootDir,
            `${relArtifactsDir}/${subdir}`,
            { expectedType: "dir" },
          );
          const safeManifest = resolveSafePathInsideRoot(
            realRootDir,
            `${relArtifactsDir}/${manifestName}`,
            { expectedType: "file" },
          );
          if (safeSub.ok && !safeManifest.exists) {
            errors.push(
              `artifacts/${subdir}/ exists without ${manifestName} (run build-and-pin.mjs manifests & pin, or pass --allow-local during pre-pin dev)`,
            );
          }
        }
      }

      // 5e. Manifest files (artifacts/*-manifest.json)
      const manifestEntries = readdirSync(artifactsDir, { withFileTypes: true })
        .filter((entry) => entry.name.endsWith("-manifest.json"))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (manifestEntries.length > 0) {
        const startErrCount = errors.length;
        for (const entry of manifestEntries) {
          const digest = checkManifestFile(
            realRootDir,
            relArtifactsDir,
            entry.name,
            allowLocal,
            errors,
          );
          if (digest) {
            manifestDigests.set(entry.name, digest);
          }
        }
        if (errors.length === startErrCount) {
          checks.push(`artifacts manifests (${manifestEntries.length} file(s))`);
        }
      }
    }
  }

  // 5f. Verify deployment variable defaults match generated manifests (strict / release mode)
  if (!allowLocal && tfAnalysis) {
    const pinErrStart = errors.length;
    let checkedPins = 0;

    for (const { manifestName, urlVar, shaVar } of MANIFEST_BINDINGS) {
      const manifestDigest = manifestDigests.get(manifestName);
      const urlDecl = tfAnalysis.variables.get(urlVar);
      const shaDecl = tfAnalysis.variables.get(shaVar);

      if (manifestDigest) {
        // Manifest exists on disk: declared deployment defaults MUST exist and match it
        if (urlDecl) {
          checkedPins++;
          if (!urlDecl.hasDefault) {
            errors.push(
              `${effectiveModulePath}/${urlDecl.file}:${urlDecl.line}: variable "${urlVar}" is missing a pinned string default (run build-and-pin.mjs pin or pass --allow-local)`,
            );
          } else {
            const check = isValidPinnedRawGithubUrl(urlDecl.defaultValue);
            if (!check.ok) {
              errors.push(
                `${effectiveModulePath}/${urlDecl.file}:${urlDecl.line}: variable "${urlVar}" default ${check.reason} (run build-and-pin.mjs pin or pass --allow-local)`,
              );
            }
          }
        }
        if (shaDecl) {
          checkedPins++;
          if (!shaDecl.hasDefault) {
            errors.push(
              `${effectiveModulePath}/${shaDecl.file}:${shaDecl.line}: variable "${shaVar}" is missing a pinned SHA-256 default matching ${manifestName} (${manifestDigest}) — run build-and-pin.mjs pin`,
            );
          } else if (shaDecl.defaultValue !== manifestDigest) {
            errors.push(
              `${effectiveModulePath}/${shaDecl.file}:${shaDecl.line}: variable "${shaVar}" default (${JSON.stringify(shaDecl.defaultValue)}) does not match ${manifestName} sha256 (${manifestDigest}) — run build-and-pin.mjs pin`,
            );
          }
        }
      } else if (requirePinned && (urlDecl || shaDecl)) {
        // Release mode: every declared manifest variable must have an existing manifest and pinned default
        checkedPins++;
        errors.push(
          `Release verification (--require-pinned): ${effectiveModulePath} declares "${urlVar}"/"${shaVar}" but ${effectiveModulePath}/artifacts/${manifestName} does not exist`,
        );
        if (urlDecl) {
          if (!urlDecl.hasDefault) {
            errors.push(
              `${effectiveModulePath}/${urlDecl.file}:${urlDecl.line}: variable "${urlVar}" is missing a pinned string default`,
            );
          } else {
            const check = isValidPinnedRawGithubUrl(urlDecl.defaultValue);
            if (!check.ok) {
              errors.push(
                `${effectiveModulePath}/${urlDecl.file}:${urlDecl.line}: variable "${urlVar}" default ${check.reason}`,
              );
            }
          }
        }
        if (shaDecl) {
          if (
            !shaDecl.hasDefault ||
            typeof shaDecl.defaultValue !== "string" ||
            !SHA256_HEX_RE.test(shaDecl.defaultValue) ||
            shaDecl.defaultValue === "0".repeat(64)
          ) {
            errors.push(
              `${effectiveModulePath}/${shaDecl.file}:${shaDecl.line}: variable "${shaVar}" default is not a pinned SHA-256 digest`,
            );
          }
        }
      }
    }

    if (checkedPins > 0 && errors.length === pinErrStart) {
      checks.push(`deployment manifest pin consistency (${checkedPins} default(s))`);
    }
  }

  return {
    ok: errors.length === 0,
    rootDir,
    modulePath: effectiveModulePath,
    checks,
    errors,
  };
}

function parseCliArgs(argv) {
  const opts = {
    dir: null,
    modulePath: null,
    runTofuValidate: false,
    allowLocal: false,
    requirePinned: false,
    json: false,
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
    } else if (!stopFlags && (arg === "--run-tofu-validate" || arg === "--tofu")) {
      opts.runTofuValidate = true;
    } else if (!stopFlags && (arg === "--allow-local" || arg === "--allow-unpinned")) {
      opts.allowLocal = true;
    } else if (!stopFlags && (arg === "--require-pinned" || arg === "--release")) {
      opts.requirePinned = true;
    } else if (!stopFlags && arg === "--json") {
      opts.json = true;
    } else if (!stopFlags && arg === "--dir") {
      const val = argv[++i];
      if (!val || val.startsWith("--")) throw new Error("Missing value for --dir");
      opts.dir = val;
    } else if (!stopFlags && arg.startsWith("--dir=")) {
      opts.dir = arg.slice("--dir=".length);
    } else if (!stopFlags && arg === "--module-path") {
      const val = argv[++i];
      if (!val || val.startsWith("--")) throw new Error("Missing value for --module-path");
      opts.modulePath = val;
    } else if (!stopFlags && arg.startsWith("--module-path=")) {
      opts.modulePath = arg.slice("--module-path=".length);
    } else if (!stopFlags && arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (opts.dir === null) {
      opts.dir = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  return opts;
}

function printUsage() {
  console.log(`Usage: node scripts/verify-edge-app.mjs [dir] [options]

Verify a Takosumi / Takoform Edge 1.0.0 application repository.

Options:
  --dir <path>           Target repository root (default: current directory)
  --module-path <path>   OpenTofu module path relative to repo root ("." for root)
  --run-tofu-validate    Run tofu fmt -check -recursive, tofu init -backend=false -lockfile=readonly, and tofu validate
  --allow-local          Allow unpinned / local manifest URLs during pre-pin development
  --allow-unpinned       Alias for --allow-local
  --require-pinned       Release mode: fail unless all declared manifests & variables.tf defaults are pinned
  --json                 Print machine-readable JSON output
  -h, --help             Show this help message`);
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
    console.error(`verify-edge-app: ${err.message}`);
    process.exitCode = 2;
  }

  if (opts) {
    if (opts.help) {
      printUsage();
    } else {
      const result = verifyEdgeApp({
        dir: opts.dir ?? process.cwd(),
        modulePath: opts.modulePath ?? undefined,
        runTofuValidate: opts.runTofuValidate,
        allowLocal: opts.allowLocal,
        requirePinned: opts.requirePinned,
      });

      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.ok) {
        console.log(`PASS verify-edge-app (${result.rootDir})`);
        for (const check of result.checks) {
          console.log(`  [ok] ${check}`);
        }
      } else {
        console.error(`FAIL verify-edge-app (${result.rootDir})`);
        for (const check of result.checks) {
          console.error(`  [ok] ${check}`);
        }
        for (const err of result.errors) {
          console.error(`  [fail] ${err}`);
        }
      }

      process.exitCode = result.ok ? 0 : 1;
    }
  }
}
