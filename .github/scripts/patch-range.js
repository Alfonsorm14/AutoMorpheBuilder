'use strict';

const { parsePatchSource, gitlabProjectId, gitlabRawFileUrl } = require('./patch-source');

const version = /^v?(\d+(?:\.\d+)*)(?:-([a-z0-9.-]+))?$/i;

// Numeric components matter for dev.9 → dev.10. A final version follows all its previews.
function compareTags(a, b) {
  const [, left, preA] = version.exec(a);
  const [, right, preB] = version.exec(b);
  const order = left.localeCompare(right, 'en', { numeric: true });
  if (order) return order;
  if (!preA || !preB) return Number(!preA) - Number(!preB);
  return preA.localeCompare(preB, 'en', { numeric: true });
}

function tagRange(tags, previous, current, stable) {
  if (!version.test(current) || !version.test(previous)) return [current];
  if (compareTags(previous, current) >= 0) return [];
  return [...new Set([...tags, current])].filter(tag => version.test(tag)
    && (!stable || !tag.includes('-'))
    && compareTags(tag, previous) > 0 && compareTags(tag, current) <= 0).sort(compareTags);
}

function versionSection(markdown, tag) {
  const lines = [];
  let depth = 0;
  let fence = '';
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading && depth && heading[1].length <= depth) break;
    if (depth) lines.push(line);
    else if (heading) {
      const token = /^(?:version\s+)?\[?([^\]\s(]+)/i.exec(heading[2])?.[1];
      if (token?.replace(/^v/, '') === tag.replace(/^v/, '')) depth = heading[1].length;
    }
  }
  return lines.join('\n');
}

async function request(url, headers, raw = false) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Notes request failed');
  const text = await response.text();
  if (Buffer.byteLength(text) > 5 * 1024 * 1024) throw new Error('Oversized notes');
  return raw ? text : JSON.parse(text);
}

function forge(repo, env) {
  const source = parsePatchSource(repo);
  const github = source.host === 'github';
  const base = github ? `https://api.github.com/repos/${source.projectPath}`
    : `https://gitlab.com/api/v4/projects/${gitlabProjectId(source)}`;
  const headers = github ? (env.GH_TOKEN ? { Authorization: `Bearer ${env.GH_TOKEN}` } : {})
    : (env.GITLAB_TOKEN ? { 'PRIVATE-TOKEN': env.GITLAB_TOKEN } : {});
  return {
    async tags() {
      const tags = [];
      const path = github ? 'tags' : 'repository/tags';
      for (let page = 1; ; page++) {
        const batch = await request(`${base}/${path}?per_page=100&page=${page}`, headers);
        if (!Array.isArray(batch)) throw new Error('Missing tags');
        tags.push(...batch.map(row => row.name));
        if (batch.length < 100) return tags;
      }
    },
    release(tag) {
      return request(`${base}/releases/${github ? 'tags/' : ''}${encodeURIComponent(tag)}`, headers);
    },
    changelog(tag) {
      if (!github) return request(gitlabRawFileUrl(source, tag, 'CHANGELOG.md'), headers, true);
      return request(`${base}/contents/CHANGELOG.md?ref=${encodeURIComponent(tag)}`,
        { ...headers, Accept: 'application/vnd.github.raw+json' }, true);
    },
  };
}

module.exports = { forge, tagRange, versionSection, compareTags };
