'use strict';

const fs = require('node:fs');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validatePatchSelections(config, previous, selections) {
  const expected = new Map();
  for (const [appId, { repo }] of Object.entries(config.patch_repos)) {
    if (!expected.has(repo)) expected.set(repo, new Set());
    expected.get(repo).add(appId);
  }
  if (!isObject(selections) || Object.keys(selections).length !== expected.size) {
    throw new Error('Expected patch selections for exactly the configured repositories.');
  }
  for (const [repo, appIds] of expected) {
    const apps = Object.hasOwn(selections, repo) ? selections[repo] : null;
    if (!isObject(apps) || Object.keys(apps).length !== appIds.size) {
      throw new Error('Expected patch selections for exactly the configured apps in each repository.');
    }
    for (const appId of appIds) {
      const toggles = Object.hasOwn(apps, appId) ? apps[appId] : null;
      if (!isObject(toggles)) throw new Error('Invalid app patch selections.');
      const existing = previous[repo]?.[appId]
        || Object.values(previous).find((entries) => entries?.[appId])?.[appId] || {};
      for (const [name, value] of Object.entries(toggles)) {
        if (!name || name.includes('\0') || typeof value !== 'boolean') {
          throw new Error('Expected non-empty patch names and Boolean values.');
        }
        if (Object.hasOwn(existing, name) && existing[name] !== value) {
          throw new Error('The metadata update changed an existing patch choice.');
        }
      }
    }
  }
}

if (require.main === module) {
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const input = process.argv[2];
  if (!input || !fs.lstatSync(input).isFile()) throw new Error('Missing patch selections artifact.');
  const selections = read(input);
  validatePatchSelections(read('config.json'), read('patches.json'), selections);
  fs.writeFileSync('patches.json', JSON.stringify(selections, null, 2) + '\n');
}

module.exports = { validatePatchSelections };
