'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const yaml = require('js-yaml');

const library = path.join(__dirname, '../pipeline/lib/checksums.sh');
const payload = 'preflight verified bytes';
const digest = createHash('sha256').update(payload).digest('hex');

test.each([
  [digest, payload, 0],
  ['', payload, 1],
  [digest, 'different cached bytes', 1],
])('requires exactly the preflight digest %#', (expected, content, status) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpp-digest-'));
  try {
    const file = path.join(dir, 'cached.mpp');
    fs.writeFileSync(file, content);
    const result = spawnSync('bash', ['-s', '--', library, file, expected], {
      input: 'source "$1"; verify_mpp_digest "$2" "$3"',
    });
    expect(result.status).toBe(status);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('passes the digest verified in check-versions to the build and its cache key', () => {
  const file = path.join(__dirname, '../../workflows/morphe-build.yml');
  const { jobs } = yaml.load(fs.readFileSync(file, 'utf8'));
  expect(jobs['check-versions'].outputs['mpp-digests']).toContain('steps.tools.outputs');
  expect(jobs.build.env.MPP_SHA256).toContain('needs.check-versions.outputs.mpp-digests');
  expect(jobs.build.steps.find((step) => step.name === 'Cache patches .mpp').with.key)
    .toContain('env.MPP_SHA256');
});
