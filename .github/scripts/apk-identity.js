'use strict';

const { versionMatches } = require('../../src/download/version-match');

function parseIdentity(badging) {
  const packageLine = badging.split('\n').find((line) => line.startsWith('package:')) || '';
  return {
    packageName: packageLine.match(/\bname='([^']+)'/)?.[1] || '',
    version: packageLine.match(/\bversionName='([^']+)'/)?.[1] || '',
  };
}

function assertIdentity(identity, packageName, version) {
  if (!identity.packageName || !identity.version) throw new Error('APK package/version metadata is unreadable');
  if (identity.packageName !== packageName) throw new Error(`Wrong APK package: ${identity.packageName}; expected ${packageName}`);
  if (!versionMatches(identity.version, version)) throw new Error(`Wrong APK version: ${identity.version}; expected ${version}`);
  return identity;
}

function readIdentity(file, execImpl = require('node:child_process').execFileSync) {
  for (const tool of ['aapt', 'aapt2']) {
    try {
      const badging = execImpl(tool, ['dump', 'badging', file], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
      const identity = parseIdentity(badging);
      if (identity.packageName) return identity;
    } catch { /* Try the other installed badging tool. */ }
  }
  return { packageName: '', version: '' };
}

function inspectIdentity(file, packageName, version, execImpl) {
  return assertIdentity(readIdentity(file, execImpl), packageName, version);
}

module.exports = { parseIdentity, assertIdentity, inspectIdentity, readIdentity };
