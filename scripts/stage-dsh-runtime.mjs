// Copy the installed, pinned upstream runtime graph without development tools.
// Preserving pnpm's paths/symlinks keeps exact locked versions and native addons.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dshEntrypoints, forbiddenRuntimePackages } from '../deploy/runtime-manifest.mjs';

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const inside = (root, path) => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`); };
const permittedPlatform = (values, current) => !values || (!values.includes(`!${current}`)
  && (!values.some(value => !value.startsWith('!')) || values.includes(current)));

function locateDependency(directory, name, root) {
  for (let cursor = directory; inside(root, cursor); cursor = dirname(cursor)) {
    const location = join(cursor, 'node_modules', name);
    if (existsSync(location)) return location;
    if (cursor === root) break;
  }
  return null;
}

export function runtimeGraph(source, entrypoints = dshEntrypoints, { includeLoader = true } = {}) {
  const root = realpathSync(source);
  const packages = new Map();
  const links = new Map();
  function visit(location, optional = false) {
    const directory = realpathSync(location);
    if (!inside(root, directory)) throw new Error(`Dependency escapes pinned runtime: ${location}`);
    const manifest = json(join(directory, 'package.json'));
    if (!permittedPlatform(manifest.os, process.platform) || !permittedPlatform(manifest.cpu, process.arch)) {
      if (optional) return;
      throw new Error(`Runtime dependency does not support this platform: ${manifest.name}`);
    }
    if (forbiddenRuntimePackages.includes(manifest.name)) throw new Error(`Development dependency in runtime graph: ${manifest.name}`);
    if (location !== directory) links.set(relative(root, location), relative(root, directory));
    if (packages.has(directory)) return;
    packages.set(directory, manifest);
    const dependencies = { ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies };
    for (const name of Object.keys(dependencies)) {
      // Optional peers represent plugin integrations, not the base runtime.
      if (manifest.peerDependenciesMeta?.[name]?.optional && !manifest.dependencies?.[name] && !manifest.optionalDependencies?.[name]) continue;
      const isOptional = Object.hasOwn(manifest.optionalDependencies ?? {}, name);
      const dependency = locateDependency(directory, name, root);
      if (!dependency) {
        if (isOptional) continue;
        throw new Error(`Missing locked runtime dependency: ${manifest.name} -> ${name}`);
      }
      visit(dependency, isOptional);
    }
  }
  for (const entry of entrypoints) visit(join(root, entry));
  if (includeLoader) {
    const loader = locateDependency(root, 'tsx', root);
    if (!loader) throw new Error('Pinned TypeScript runtime loader is missing');
    visit(loader);
  }
  return { root, packages, links };
}

export function stageRuntime(source, destination, entrypoints = dshEntrypoints, options) {
  const graph = runtimeGraph(source, entrypoints, options);
  const target = resolve(destination);
  if (inside(graph.root, target) || inside(target, graph.root) || existsSync(target)) throw new Error('Runtime output must be a new, separate directory');
  mkdirSync(target, { recursive: true });
  const ignored = new Set(['node_modules', '.git', '__tests__', 'tests', 'test', '__fixtures__', 'fixtures', 'coverage']);
  const copy = (path, filter) => {
    const from = join(graph.root, path); const to = join(target, path);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true, dereference: false, verbatimSymlinks: true, filter });
  };
  for (const [directory] of graph.packages) {
    const external = relative(graph.root, directory).split(sep).includes('node_modules');
    copy(relative(graph.root, directory), (path) => {
      const parts = relative(directory, path).split(sep);
      if (parts.some(part => ignored.has(part))) return false;
      if (!external && /(?:\.(?:test|spec)\.[cm]?[jt]sx?|(?:^|[\\/])vitest\.config\.[^/\\]+)$/.test(path)) return false;
      // Upstream source imports can require assets; retain every non-test file.
      return true;
    });
  }
  for (const [link, dependency] of graph.links) {
    const path = join(target, link);
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) symlinkSync(relative(dirname(path), join(target, dependency)), path, 'dir');
  }
  for (const name of readdirSync(graph.root)) {
    if (name === '.git' || name === 'package.json' || /^tsconfig.*\.json$/.test(name) || /^(?:LICENSE|NOTICE)(?:\.|$)/i.test(name)) copy(name);
  }
  const manifest = [...graph.packages].map(([path, value]) => ({ path: relative(graph.root, path).replaceAll('\\', '/'), name: value.name, version: value.version }));
  writeFileSync(join(target, 'production-runtime.json'), `${JSON.stringify({ entrypoints, packages: manifest }, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination) throw new Error('Usage: node scripts/stage-dsh-runtime.mjs SOURCE NEW_OUTPUT');
  const packages = stageRuntime(source, destination);
  console.log(`Staged ${packages.length} locked runtime packages; development dependencies excluded.`);
}
