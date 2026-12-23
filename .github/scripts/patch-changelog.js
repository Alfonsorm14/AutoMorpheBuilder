'use strict';

const fs = require('node:fs');
const { parsePatchSource } = require('./patch-source');
const { forge, tagRange, versionSection } = require('./patch-range');

const nestedCategory = /^(new features|features|bug fixes|fixes|improvements|updated app support|compatibility updates|breaking changes)$/i;
const normalize = (value) => value.trim().toLowerCase();
const appLabels = (appId, app) => new Set([
  appId, app.name, app.display_name || '',
  ...(appId === 'com.google.android.apps.youtube.music' ? ['YT Music', 'YouTube Music'] : []),
].filter(Boolean).map(normalize));

function plainMarkdown(text) {
  // Upstream text is data, not HTML, a mention, a provenance marker or a link.
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/@/g, '&#64;')
    .replace(/[\\*_[\]~#]/g, '\\$&');
}

function appChanges(body, labels, wholeRepo = false) {
  const changes = [];
  let appHeading = 0;
  let fence = '';
  for (const line of body.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const label = heading[2].split(/\s+·\s+/)[0].replace(/^\*\*(.*)\*\*$/, '$1');
      if (labels.has(normalize(label))) appHeading = level;
      else if (level <= appHeading || !nestedCategory.test(label.replace(/^[^a-z]*/i, ''))) appHeading = 0;
      continue;
    }
    const bullet = (wholeRepo ? /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/ : /^[-*+]\s+(.+)$/).exec(line)?.[1];
    if (!bullet) continue;
    const prefix = /^\*\*([^*]+?):\*\*|^\*\*([^*]+?)\*\*:/.exec(bullet);
    if (wholeRepo) {
      changes.push(bullet);
      continue;
    }
    if (prefix) {
      const names = normalize((prefix[1] || prefix[2]).split(/\s+-\s+/)[0]);
      if (!labels.has(names) && !names.split(/\s*[/&,]\s*/).some((name) => labels.has(name))) continue;
    } else if (!appHeading) continue;
    changes.push(bullet);
  }
  return changes;
}

function cleanNote(line) {
  return line.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\((?:(?:discussion|issue|pr)\s+)?(?:#\d+|[a-f0-9]{7,40})(?:,\s*#\d+)*\)/gi, '')
    .replace(/#\d+|\*\*|`|\b[a-f0-9]{40,64}\b/gi, '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
}

async function collectNotes(appId, app, current, previous, api, warn = () => {}) {
  const labels = appLabels(appId, app);
  const stable = app.branch === 'main';
  const dedicated = app.changelog_scope === 'repo';
  const parse = text => appChanges(text, labels, dedicated);
  let tags = [current];
  if (previous && previous !== current) {
    try {
      tags = tagRange(await api.tags(), previous, current, stable);
    } catch {
      warn();
    }
  } else if (previous === current) return [];
  const seen = new Set();
  const blocks = [];
  for (const tag of tags.reverse()) {
    let release;
    try {
      release = await api.release(tag);
    } catch {
      warn();
    }
    if (release?.draft || (stable && release?.prerelease)) continue;
    const body = release?.body || release?.description || '';
    let changes = parse(body);
    let unavailable = false;
    if (!changes.length) {
      let section = '';
      try {
        section = versionSection(await api.changelog(tag) || '', tag);
        changes = parse(section);
      } catch {
        warn();
      }
      if (dedicated && !changes.length) {
        // A dedicated project can also publish a plain paragraph without a list.
        const prose = (section.trim() || body).replace(/(```|~~~)[\s\S]*?\1/g, '');
        changes = prose.split(/\r?\n/).map(line => line.trim())
          .filter(line => line && !/^(?:#|<!--|https?:|[-=*]+$|\[.*\]\(.*\)$)/i.test(line));
      }
      unavailable = !release && !changes.length;
      if (unavailable) warn();
    }
    const lines = [];
    for (const change of changes) {
      const line = cleanNote(change);
      const key = line.toLowerCase();
      if (line && !seen.has(key)) lines.push(line);
      seen.add(key);
    }
    blocks.push({ tag, lines, unavailable, repeated: changes.length > 0 && !lines.length });
  }
  return blocks;
}

function releaseBlock(repo, { tag, lines, unavailable, repeated }) {
  const source = parsePatchSource(repo);
  const encoded = encodeURIComponent(tag);
  const url = source.host === 'github' ? `https://github.com/${source.projectPath}/releases/tag/${encoded}`
    : `https://gitlab.com/${source.projectPath}/-/releases/${encoded}`;
  const empty = unavailable ? 'Upstream release notes unavailable.' :
    repeated ? 'Changes already listed above.' : 'No app-specific entries found in the upstream notes.';
  return [`**[${plainMarkdown(repo)} ${plainMarkdown(tag)}](${url})**`, '',
    ...(lines.length ? lines.map(line => `- ${plainMarkdown(line)}`) : [empty]), ''];
}

async function buildChangelog(env = process.env) {
  const { APP_ID, PATCH_REPO, PATCH_TAG, CONFIG_FILE, EXTRA_PATCH_TAGS } = env;
  if (!APP_ID || !PATCH_REPO || !PATCH_TAG) throw new Error('Missing app, patch repo or patch tag');
  const config = JSON.parse(fs.readFileSync(CONFIG_FILE || 'config.json', 'utf8'));
  const app = config.patch_repos[APP_ID];
  const previous = JSON.parse(env.PREVIOUS_PATCHES || '{}')[APP_ID];
  const extras = Object.entries(JSON.parse(EXTRA_PATCH_TAGS || '{}') || {}).filter(([repo]) => repo !== PATCH_REPO);
  const sources = [[PATCH_REPO, PATCH_TAG], ...extras];
  const blocks = await Promise.all(sources.map(async ([repo, tag]) => {
    const primary = repo === PATCH_REPO;
    // Rebuilding an identical patch tag should retain its original release notes.
    const entries = await collectNotes(APP_ID, primary ? app : { name: app.name, display_name: app.display_name },
      tag, primary && previous !== tag ? previous : null, forge(repo, env), () => console.warn('::warning::Incomplete patch notes.'));
    return entries.flatMap(row => releaseBlock(repo, row));
  }));
  const lines = ['### Patch changelog', '', 'App-specific entries from the patch bundle releases used for this build.', ''];
  let bytes = 0;
  for (const line of blocks.flatMap((block) => [...block, ''])) {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > 24 * 1024) {
      lines.push('', 'More app-specific entries are available in the linked upstream notes.');
      break;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

if (require.main === module) {
  buildChangelog().then(console.log).catch(() => {
    console.warn('::warning::Could not collect patch notes.');
    console.log('### Patch changelog\n\nUpstream release notes unavailable.');
  });
}

module.exports = { collectNotes, cleanNote, plainMarkdown, appChanges };
