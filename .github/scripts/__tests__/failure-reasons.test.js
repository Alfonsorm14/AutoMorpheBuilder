'use strict';

const { downloadReasons, patchFailureAnnotation, noPatchesAnnotation, outputPackageAnnotation, parseDownloaderOutput, wrongBuildAnnotation, wrongBuildFromStderr } = require('../failure-reasons');

describe('downloadReasons', () => {
  test('names each source tried and skips unconfigured ones', () => {
    expect(downloadReasons([
      '[apkeep] Failed: APKPure does not have com.x@1 - version not available',
      '[apkmirror-api] Failed: APKMIRROR_API_USER and/or APKMIRROR_API_PASS are not set.',
      '[apkmirror] Failed: APKMirror Cloudflare block (HTTP 403)',
    ].join('\n'))).toEqual(["APKPure doesn't have this version", 'APKMirror blocked the runner (Cloudflare)']);
  });

  test("APKPure's real cause wins over its generic rethrow", () => {
    expect(downloadReasons([
      '[apkeep] Failed: connection reset',
      '[apkeep] Failed: APKPure does not have com.x@1 - version not available',
    ].join('\n'))).toEqual(['APKPure failed (connection reset)']);
  });

  test('empty output gives no reasons', () => expect(downloadReasons('')).toEqual([]));
});

describe('patchFailureAnnotation', () => {
  test('uses the root PatchException and names the failed patches', () => {
    expect(patchFailureAnnotation([
      'SEVERE: ERROR: Failed: Spoof, signature: x',
      'Caused by: a.PatchException: outer',
      'Caused by: b.PatchException: 100% broken',
    ].join('\n'))).toBe('::error title=Patch failed (Spoof signature x)::100%25 broken');
  });

  test('falls back to the aborted line', () => {
    expect(patchFailureAnnotation('x ERROR: Patching aborted: bad input')).toBe('::error title=Patch failed::Patching aborted: bad input');
  });

  test('gives nothing when the log has no reason', () => expect(patchFailureAnnotation('exit 1')).toBeNull());
});

describe('noPatchesAnnotation', () => {
  // Real lines from morphe-desktop v2.7.0 patching a Facebook build that
  // HushFacebook's patches did not list.
  const skippedAll = [
    'INFO: Filtering patches for com.facebook.katana v589.0.0.103.55...',
    'INFO: Skipping "AMOLED black theme": incompatible with com.facebook.katana 589.0.0.103.55',
    'INFO: Skipping "Hushfacebook settings": incompatible with com.facebook.katana 589.0.0.103.55',
    'INFO: Applying 0 patches...',
    'INFO: Saved to /tmp/morphe_facebook_patched.apk',
  ].join('\n');

  test('flags a run that applied 0 patches and names why', () => {
    const a = noPatchesAnnotation(skippedAll);
    expect(a).toMatch(/^::error title=No patches applied::The patcher applied 0 patches/);
    expect(a).toContain('2 patches were skipped as incompatible with com.facebook.katana 589.0.0.103.55');
    expect(a).not.toMatch(/\n/);
  });

  test('without incompatible lines it still flags 0 patches', () => {
    expect(noPatchesAnnotation('INFO: Applying 0 patches...')).toMatch(/Check the enabled and disabled patches/);
  });

  test('passes a run that applied patches', () => {
    expect(noPatchesAnnotation('INFO: Skipping "X": incompatible with a 1\nINFO: Applying 130 patches...')).toBeNull();
  });

  test('passes a log without the count line', () => {
    expect(noPatchesAnnotation('exit 0')).toBeNull();
    expect(noPatchesAnnotation(undefined)).toBeNull();
  });

  test('the CLI exits 1 and prints the annotation only when no patch was applied', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { spawnSync } = require('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nopatch-'));
    const script = path.join(__dirname, '..', 'failure-reasons.js');
    try {
      fs.writeFileSync(path.join(dir, 'zero.log'), skippedAll);
      fs.writeFileSync(path.join(dir, 'ok.log'), 'INFO: Applying 3 patches...');
      const zero = spawnSync(process.execPath, [script, '--no-patches', path.join(dir, 'zero.log')], { encoding: 'utf8' });
      expect(zero.status).toBe(1);
      expect(zero.stdout).toMatch(/^::error title=No patches applied::/);
      const ok = spawnSync(process.execPath, [script, '--no-patches', path.join(dir, 'ok.log')], { encoding: 'utf8' });
      expect(ok.status).toBe(0);
      expect(ok.stdout).toBe('');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('outputPackageAnnotation', () => {
  test('accepts a matching package ID', () => {
    expect(outputPackageAnnotation('org.example.patched', 'org.example.patched')).toBeNull();
  });

  test('reports both package IDs on mismatch', () => {
    expect(outputPackageAnnotation('org.example.stock', 'org.example.patched'))
      .toBe('::error title=Unexpected package name::Unexpected package name: org.example.stock (expected org.example.patched)');
  });

  test('rejects unreadable metadata', () => {
    expect(outputPackageAnnotation('', 'org.example.patched'))
      .toBe('::error title=Unreadable package name::Could not read the patched APK package name (expected org.example.patched).');
  });
});

describe('Wrong build annotation', () => {
  const message = 'Wrong build: every download of com.facebook.katana 586.0.0.52.53 was for older Android (API 28+); the patches need API 30+. Patch the arm64-v8a (Android 11+) build of com.facebook.katana instead.';

  test("the downloader's failure JSON on stdout becomes its own ::error:: line", () => {
    const parsed = parseDownloaderOutput(JSON.stringify({ success: false, error: message }));
    expect(parsed).toEqual({ ok: false, error: message });
    expect(wrongBuildAnnotation(parsed.error)).toBe(`::error title=Wrong build::${message}`);
  });

  test('other errors, and no output at all, give no such annotation', () => {
    expect(wrongBuildAnnotation('All sources failed')).toBeNull();
    expect(wrongBuildAnnotation(parseDownloaderOutput('').error)).toBeNull();
    expect(wrongBuildAnnotation(undefined)).toBeNull();
  });

  test('escapes characters that would break the annotation', () => {
    expect(wrongBuildAnnotation('Wrong build: 100%\nnext')).toBe('::error title=Wrong build::Wrong build: 100%25%0Anext');
  });

  test('parseDownloaderOutput reads success and garbage', () => {
    expect(parseDownloaderOutput('{"success":true,"path":"x"}')).toEqual({ ok: true, result: { success: true, path: 'x' } });
    expect(parseDownloaderOutput('not json').error).toMatch(/could not parse/);
  });
});

describe('Wrong build rebuilt from the downloader log (it was killed before printing its error)', () => {
  const info = { appId: 'com.facebook.katana', version: '586.0.0.52.53', arch: 'arm64-v8a' };
  const stderr = [
    '[download] Trying cache for com.facebook.katana v586.0.0.52.53',
    '[min-sdk] url-cache: build is for Android API 28+, the patches need API 30+',
    '[min-sdk] apkeep: build is for Android API 26+, the patches need API 30+',
    '[apkeep] Attempting download',
  ].join('\n');

  test('names the highest rejected API and the floor', () => {
    expect(wrongBuildFromStderr(stderr, info)).toBe('Wrong build: every download of com.facebook.katana 586.0.0.52.53 was for older Android (API 28+); '
      + 'the patches need API 30+. Patch the arm64-v8a (Android 11+) build of com.facebook.katana instead.');
    expect(wrongBuildAnnotation(wrongBuildFromStderr(stderr, info))).toMatch(/^::error title=Wrong build::Wrong build:/);
  });

  test('null when nothing was rejected', () => {
    expect(wrongBuildFromStderr('[min-sdk] apkeep: minimum Android unknown; keeping the file', info)).toBeNull();
    expect(wrongBuildFromStderr('', info)).toBeNull();
    expect(wrongBuildFromStderr(undefined, info)).toBeNull();
  });
});
