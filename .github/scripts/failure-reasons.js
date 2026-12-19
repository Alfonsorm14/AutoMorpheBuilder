#!/usr/bin/env node
'use strict';

/**
 * Plain reasons for a failed APK download or patch, as read from the tools' own
 * output, so the run's annotation says why and not only "exit code 1".
 */

const SOURCES = [
  { tag: 'apkeep', name: 'APKPure' },
  { tag: 'apkmirror-api', name: 'APKMirror API' },
  { tag: 'apkmirror', name: 'APKMirror' },
];

/** Pure. One short reason per source that was tried, from the downloader's stderr. */
function downloadReasons(stderr) {
  const lines = String(stderr || '').split('\n');
  const out = [];
  for (const { tag, name } of SOURCES) {
    const marker = `[${tag}] Failed: `;
    const whys = lines.filter((l) => l.includes(marker)).map((l) => l.slice(l.indexOf(marker) + marker.length).trim());
    if (!whys.length) continue;
    // APKPure logs the real cause, then always rethrows "version not available".
    const generic = (w) => /version not available/i.test(w);
    const why = [...whys].reverse().find((w) => !generic(w)) || whys[whys.length - 1];
    if (/not set/i.test(why)) continue; // not configured, so never really tried
    if (generic(why)) out.push(`${name} doesn't have this version`);
    else if (/cloudflare/i.test(why)) out.push(`${name} blocked the runner (Cloudflare)`);
    else out.push(`${name} failed (${why.slice(0, 160)})`);
  }
  return out;
}

/** Pure. The GitHub annotation for a failed patch log, or null if the log gives no reason. */
function patchFailureAnnotation(log) {
  const lines = String(log || '').split('\n');
  const last = (re) => lines.filter((l) => re.test(l)).pop();
  const caused = last(/Caused by: .*PatchException: /);
  const aborted = last(/ERROR: Patching aborted/);
  const why = caused ? caused.replace(/^.*PatchException: /, '') : aborted && aborted.replace(/^.*ERROR: /, '');
  if (!why) return null;
  // Commas and colons would end the title property.
  const failed = lines.filter((l) => /ERROR: Failed: /.test(l))
    .map((l) => l.replace(/^.*ERROR: Failed: /, '').replace(/[,:%]/g, '').trim()).join('; ');
  return `::error title=Patch failed${failed ? ` (${failed})` : ''}::${why.trim().replace(/%/g, '%25')}`;
}

/**
 * Pure. The GitHub annotation when the patcher applied no patches, else null.
 * morphe-desktop logs `Applying N patches...`; with N = 0 (every patch skipped,
 * e.g. as incompatible with the downloaded build) it still writes the APK,
 * unpatched, and exits 0, which would publish a stock app. A log without that
 * line gives null: only what the log shows is judged.
 */
function noPatchesAnnotation(log) {
  const text = String(log || '');
  const counts = [...text.matchAll(/Applying (\d+) patches\.\.\./g)].map((m) => Number(m[1]));
  if (!counts.length || counts[counts.length - 1] > 0) return null;
  const incompatible = [...text.matchAll(/Skipping "[^"\n]*": incompatible with ([^\n]+)/g)];
  const target = incompatible.length ? incompatible[0][1].trim() : '';
  const why = incompatible.length
    ? `${incompatible.length} patches were skipped as incompatible with ${target} (the patches may name other build numbers). Patch a build they support.`
    : 'Check the enabled and disabled patches for this app.';
  return `::error title=No patches applied::The patcher applied 0 patches, so the APK is unpatched and was not published. ${why}`
    .replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** Pure. Report a mismatched or unreadable patched APK package ID. */
function outputPackageAnnotation(actual, expected) {
  if (!actual) {
    return `::error title=Unreadable package name::Could not read the patched APK package name (expected ${expected}).`;
  }
  if (actual === expected) return null;
  const message = `Unexpected package name: ${actual} (expected ${expected})`;
  return `::error title=Unexpected package name::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`;
}

/**
 * Pure. What the unified-downloader printed on stdout, as { ok, result } or
 * { ok: false, error }.
 */
function parseDownloaderOutput(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return { ok: false, error: 'unified-downloader produced no output' };
  try {
    const parsed = JSON.parse(text);
    return parsed.success ? { ok: true, result: parsed } : { ok: false, error: parsed.error || 'unknown' };
  } catch (e) {
    return { ok: false, error: `could not parse unified-downloader output: ${e.message}` };
  }
}

/**
 * Pure. The "Wrong build:" message rebuilt from the downloader's own
 * `[min-sdk] <source>: build is for Android API X+, the patches need API N+`
 * log lines, for when the downloader was killed before it could print its
 * error. Null when no such line exists.
 */
function wrongBuildFromStderr(stderr, { appId, version, arch }) {
  const rejected = [];
  let floor = 0;
  for (const m of String(stderr || '').matchAll(/\[min-sdk\] [^\n]*?build is for Android API (\d+)\+, the patches need API (\d+)\+/g)) {
    rejected.push(Number(m[1]));
    floor = Number(m[2]);
  }
  if (!rejected.length) return null;
  return require('../../src/download/min-sdk').wrongBuildMessage({ appId, version, rejectedSdks: rejected, floor, arch: arch || 'arm64-v8a' });
}

/**
 * Pure. The GitHub annotation for the downloader's "Wrong build:" error (every
 * download was for an older Android than the patches need), else null.
 */
function wrongBuildAnnotation(error) {
  const text = String(error || '');
  if (!text.startsWith('Wrong build:')) return null;
  return `::error title=Wrong build::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`;
}

if (require.main === module) {
  // `--no-patches <log>`: print the annotation and exit 1 if no patch was applied.
  if (process.argv[2] === '--no-patches') {
    const annotation = noPatchesAnnotation(require('node:fs').readFileSync(process.argv[3], 'utf8'));
    if (annotation) {
      console.log(annotation);
      process.exitCode = 1;
    }
  } else if (process.argv[2] === '--output-package') {
    const { packageName } = require('./apk-identity').readIdentity(process.argv[3]);
    const annotation = outputPackageAnnotation(packageName, process.argv[4]);
    console.log(annotation ?? packageName);
    if (annotation) process.exitCode = 1;
  } else {
    const annotation = patchFailureAnnotation(require('node:fs').readFileSync(process.argv[2], 'utf8'));
    if (annotation) console.log(annotation);
  }
}

module.exports = { downloadReasons, patchFailureAnnotation, noPatchesAnnotation, outputPackageAnnotation, parseDownloaderOutput, wrongBuildAnnotation, wrongBuildFromStderr };
