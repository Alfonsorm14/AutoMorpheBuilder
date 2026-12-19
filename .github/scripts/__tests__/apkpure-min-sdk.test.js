'use strict';

// APKPure filters its version listing by the device Android it is told
// (`x-sv`). An app with `min_sdk` in config.json must be asked for as a
// device of that Android, or the builds it needs are never listed; and the
// builds listed only from that Android on must be tried first.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PKG = 'com.example.floor';
const VER = '1.2.3';

/** An APKPure-style XAPK URL for build `vc` of size `s`; `tag` changes the URL alone. */
function variantUrl(vc, s, tag = 'a') {
  const inner = Buffer.from(`dev=Example&t=xapk&s=${s}&vn=${VER}&vc=${vc}`).toString('base64');
  return `https://download.pureapk.com/b/XAPK/${tag}${vc}?_fn=x&c=1|TOOLS|${inner}`;
}

// Android 9 builds (listed for every device) are the smaller ones; the
// Android 11 build is the largest, so size order alone would try it last.
const OLD_A = 101;
const OLD_B = 102;
const NEW_11 = 111;

function listingFor(sdk, tag) {
  const urls = [variantUrl(OLD_A, 1000, tag), variantUrl(OLD_B, 2000, tag)];
  if (Number(sdk) >= 30) urls.push(variantUrl(NEW_11, 9000, tag));
  return urls.join('\n');
}

function fakeFetch({ olderFails = false } = {}) {
  let call = 0;
  return jest.fn((url, init = {}) => {
    if (String(url).includes('/cms/app_version')) {
      call += 1;
      const sdk = init.headers['x-sv'];
      if (olderFails && sdk === '29') return Promise.reject(new Error('listing down'));
      return Promise.resolve({ ok: true, text: () => Promise.resolve(listingFor(sdk, `f${call}`)) });
    }
    // Zip-tail probes: no ranged answer, so the ABI cannot reorder anything.
    return Promise.resolve({ ok: false, status: 404, headers: { get: () => '' }, body: null });
  });
}

describe('APKPure listing for an app with a minimum Android', () => {
  const originalCwd = process.cwd();
  const originalFetch = global.fetch;
  let dir;
  let dl;

  function useConfig(minSdk) {
    const entry = { patches_repo: 'example/patches' };
    if (minSdk !== undefined) entry.min_sdk = minSdk;
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ preferred_arch: 'arm64-v8a', patch_repos: { [PKG]: entry } }));
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amb-floor-'));
    process.chdir(dir);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    dl = require('../unified-downloader');
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(dir, { recursive: true, force: true });
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test('x-sv is the app min_sdk when above 29, else 29', () => {
    useConfig(30);
    expect(dl.apkpureDeviceSdk(PKG)).toBe(30);
    expect(dl.apkpureDeviceSdk('com.other.app')).toBe(29);
    useConfig(26);
    expect(dl.apkpureDeviceSdk(PKG)).toBe(29);
    useConfig();
    expect(dl.apkpureDeviceSdk(PKG)).toBe(29);
  });

  test('resolveApkeepVariant asks as Android 11 and picks the build listed only from Android 11', async () => {
    useConfig(30);
    global.fetch = fakeFetch();
    const url = await dl.resolveApkeepVariant(PKG, VER);
    expect(url).toContain(`f1${NEW_11}`);
    const listingCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/cms/app_version'));
    expect(listingCalls.map(([, init]) => init.headers['x-sv'])).toEqual(['30', '29']);
  });

  test('without min_sdk nothing changes: one listing as Android 10, smallest first', async () => {
    useConfig();
    global.fetch = fakeFetch();
    const url = await dl.resolveApkeepVariant(PKG, VER);
    expect(url).toContain(`f1${OLD_A}`);
    const listingCalls = global.fetch.mock.calls.filter(([u]) => String(u).includes('/cms/app_version'));
    expect(listingCalls.map(([, init]) => init.headers['x-sv'])).toEqual(['29']);
  });

  test('if the older listing fails, the order is left as it was', async () => {
    useConfig(30);
    const fetchImpl = fakeFetch({ olderFails: true });
    const urls = [variantUrl(OLD_A, 1000), variantUrl(NEW_11, 9000)];
    await expect(dl.preferFloorVariants(PKG, VER, urls, fetchImpl)).resolves.toEqual(urls);
  });

  test('a single variant needs no comparison', async () => {
    useConfig(30);
    const fetchImpl = fakeFetch();
    const urls = [variantUrl(OLD_A, 1000)];
    await expect(dl.preferFloorVariants(PKG, VER, urls, fetchImpl)).resolves.toBe(urls);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
