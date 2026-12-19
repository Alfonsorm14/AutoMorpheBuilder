'use strict';

const { validatePatchSelections } = require('../validate-patch-selections');

const config = { patch_repos: { 'org.example.app': { repo: 'example/patches' } } };
const previous = { 'example/patches': { 'org.example.app': { Existing: false } } };

test('allows Boolean selections for the configured app and preserves existing choices', () => {
  expect(() => validatePatchSelections(config, previous, {
    'example/patches': { 'org.example.app': { Existing: false, New: true } },
  })).not.toThrow();
});

test.each([
  { 'other/repo': { 'org.example.app': {} } },
  { 'example/patches': { 'org.example.unrelated': {} } },
  { 'example/patches': { 'org.example.app': { Existing: true } } },
  { 'example/patches': { 'org.example.app': { New: 'true' } } },
])('rejects invalid metadata artifact %j', (next) => {
  expect(() => validatePatchSelections(config, previous, next)).toThrow();
});
