'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { collectNotes, plainMarkdown } = require('./patch-changelog');
const { forge } = require('./patch-range');
const { checkSummary } = require('./novedades-summary');

const titles = { youtube: 'YouTube', ytmusic: 'YT Music', tiktok: 'TikTok' };
const validTag = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,150}$/;
const currentFile = 'NOVEDADES.md';
const archiveFile = 'docs/novedades-archivo.md';
const currentHeader = '# Novedades\n\n[Consultar el archivo de novedades](docs/novedades-archivo.md)';
const archiveHeader = '# Archivo de novedades\n\n[Volver a las novedades recientes](../NOVEDADES.md)';

// Do this before creating or replacing any release. The patch table in every
// release contains ALL apps, so match the release name before reading a row.
function snapshot(releases, apps) {
  const versions = {};
  const rows = releases.filter(r => !r.draft && r.published_at && /<!-- build-input:[a-f0-9]{64} -->/.test(r.body))
    .sort((a, b) => b.published_at.localeCompare(a.published_at));
  for (const [id, app] of Object.entries(apps)) {
    const row = rows.find(r => r.tag_name.startsWith(`${app.name}-v`) && /^\d/.test(r.tag_name.slice(app.name.length + 2)));
    if (!row) continue;
    const prefix = `- ${id}: `;
    const tag = row.body.split(/\r?\n/).find(line => line.startsWith(prefix))?.slice(prefix.length);
    if (tag && validTag.test(tag) && row.tag_name.endsWith(`-${tag}`)) versions[id] = tag;
  }
  return versions;
}

function publications(env, apps) {
  const published = new Set(JSON.parse(env.PUBLISHED_TAGS || '[]'));
  const matrix = JSON.parse(env.MATRIX || '[]');
  const previous = JSON.parse(env.PREVIOUS_PATCHES || '{}');
  return [...published].map(tag => {
    const row = matrix.find(m => tag.startsWith(`${m.name}-v`) && tag.endsWith(`-${m.patchTag}`));
    const app = apps[row?.appId];
    if (!app || app.name !== row.name || row.patchRepo !== app.repo || !validTag.test(tag)
      || !validTag.test(row.patchTag)) throw new Error('Unplanned publication');
    const version = tag.slice(app.name.length + 2, -row.patchTag.length - 1);
    const before = previous[row.appId];
    if (!/^\d[\w.+-]*$/.test(version) || (before != null && !validTag.test(before))) throw new Error('Invalid version');
    const name = app.display_name || titles[app.name] || app.name[0].toUpperCase() + app.name.slice(1);
    const bundle = app.repo === 'MorpheApp/morphe-patches' ? 'Morphe' : app.repo.split('/').pop();
    return { tag, name, version, bundle, before, patch: row.patchTag, app, id: row.appId };
  });
}

// Recreate all metadata locally. Neither links nor file paths are job inputs.
function verifiedEntries(env, apps) {
  const rows = publications(env, apps);
  const { sha, entries, ...extra } = JSON.parse(env.NOVEDADES_RESULT);
  if (!env.GITHUB_SHA || sha !== env.GITHUB_SHA || Object.keys(extra).length || !Array.isArray(entries)
    || entries.length !== rows.length) throw new Error('Invalid run');
  return rows.map((row, i) => {
    const { tag, summary, ...unknown } = entries[i];
    if (tag !== row.tag || Object.keys(unknown).length) throw new Error('Invalid release');
    return { ...row, summary: checkSummary(summary) };
  });
}

function summaryLines({ summary, before, patch }) {
  if (!summary.novedades.length && !summary.arreglos.length) return [before === patch ? 'Sin cambios en la versión de los parches.'
    : 'Sin notas específicas disponibles para esta versión.'];
  return [...summary.novedades.map(text => summary.original ? `(sin traducir) ${text}` : text),
    ...summary.arreglos.map(text => `Arreglo · ${text}`)];
}

function entryText(row, repo) {
  const { name, version, bundle, before, patch, tag } = row;
  const title = `${name} ${version} · ${bundle} ${before || '—'} → ${patch}`;
  return [`### [${plainMarkdown(title)}](https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)})`,
    '', ...summaryLines(row).map(text => `- ${plainMarkdown(text)}`)].join('\n');
}

function history(current, archive, entries, repo, today) {
  const days = new Map();
  function add(date, body) {
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(body.trim());
  }
  for (const [file, header] of [[current, currentHeader], [archive, archiveHeader]]) {
    const [intro, ...sections] = file.trim().split(/^## (\d\d)-(\d\d)-(\d{4})\r?$/m);
    if (intro.trim() !== header) throw new Error('Unrecognized history');
    for (let i = 0; i < sections.length; i += 4) {
      const [d, m, y, body] = sections.slice(i, i + 4);
      const date = `${y}-${m}-${d}`;
      if (new Date(date).toISOString().slice(0, 10) !== date || !body.trim().startsWith('### ')) throw new Error('Invalid day');
      add(date, body);
    }
  }
  const known = new Set([...(current + '\n' + archive).matchAll(/^### .+\/releases\/tag\/([^)]+)\)$/gm)].map(m => m[1]));
  for (const row of entries) {
    const id = encodeURIComponent(row.tag);
    if (!known.has(id)) add(today, entryText(row, repo));
    known.add(id);
  }
  const recent = [currentHeader];
  const old = [archiveHeader];
  for (const day of [...days.keys()].sort().reverse()) {
    const destination = Date.parse(today) - Date.parse(day) > 90 * 86400000 ? old : recent;
    destination.push(`## ${day.split('-').reverse().join('-')}`, ...days.get(day));
  }
  return { current: recent.join('\n\n') + '\n', archive: old.join('\n\n') + '\n' };
}

async function prepare(rows, env) {
  const results = [];
  for (const row of rows) {
    let notes = [];
    const warn = () => console.warn('::warning::No se pudieron leer todas las notas de parches.');
    try {
      const blocks = await collectNotes(row.id, row.app, row.patch, row.before, forge(row.app.repo, env), warn);
      notes = blocks.flatMap(({ tag, lines }) => lines.map(text => ({ tag, text })));
    } catch {
      warn();
    }
    results.push({ name: row.name, tag: row.tag, notes });
  }
  return results;
}

async function main(env) {
  const apps = JSON.parse(fs.readFileSync('config.json', 'utf8')).patch_repos;
  switch (process.argv[2]) {
    case 'snapshot': {
      const pages = JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp',
        `repos/${env.GITHUB_REPOSITORY}/releases?per_page=100`],
      { encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 }));
      fs.appendFileSync(env.GITHUB_OUTPUT, `previous=${JSON.stringify(snapshot(pages.flat(), apps))}\n`);
      break;
    }
    case 'collect':
      fs.writeFileSync(process.argv[3], JSON.stringify(await prepare(publications(env, apps), env)));
      break;
    case 'write': {
      const rows = verifiedEntries(env, apps);
      for (const path of [currentFile, archiveFile]) {
        if (!fs.lstatSync(path).isFile()) throw new Error('Expected regular file');
      }
      const result = history(fs.readFileSync(currentFile, 'utf8'), fs.readFileSync(archiveFile, 'utf8'),
        rows, env.GITHUB_REPOSITORY, new Date().toISOString().slice(0, 10));
      fs.writeFileSync(currentFile, result.current);
      fs.writeFileSync(archiveFile, result.archive);
      break;
    }
    default: throw new Error('Unknown command');
  }
}

if (require.main === module) main(process.env).catch(() => {
  console.warn('::warning::No se pudo completar el registro de novedades.');
  process.exitCode = 1;
});

module.exports = { snapshot, publications, verifiedEntries, summaryLines, history, entryText, currentHeader, archiveHeader };
