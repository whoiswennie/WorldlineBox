import { lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Always target the sibling of this checkout's scripts directory, never cwd
// or a path supplied on the command line.
const root = fileURLToPath(new URL('../', import.meta.url));
const out = path.resolve(root, 'out');
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--dry-run')) {
  throw new Error('Usage: node scripts/clean-out.mjs [--dry-run]');
}
if (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).name !== 'worldlinebox') {
  throw new Error('Expected a WorldlineBox project.');
}

function checkPath(target) {
  const stat = lstatSync(target);
  if (stat.isSymbolicLink() || path.relative(target, realpathSync.native(target)) !== '') {
    throw new Error(`Refusing a redirected output path: ${target}`);
  }
  return stat;
}

const info = lstatSync(out, { throwIfNoEntry: false });
if (!info) {
  console.log(`No build output at ${out}`);
} else {
  if (!checkPath(out).isDirectory()) throw new Error(`Expected a directory: ${out}`);
  const targets = readdirSync(out).map(name => path.resolve(out, name));
  // Validate the entire selection before deleting any previous release.
  for (const target of targets) {
    if (path.dirname(target) !== out) throw new Error(`Outside build output: ${target}`);
    checkPath(target);
    console.log(target);
  }
  if (args[0] === '--dry-run') {
    console.log(`Would remove ${targets.length} entries under ${out}`);
  } else {
    for (const target of targets) {
      checkPath(target);
      rmSync(target, { recursive: true, maxRetries: 3, retryDelay: 250 });
    }
    if (readdirSync(out).length) throw new Error(`New files appeared in ${out} during cleanup.`);
    console.log(`Cleaned ${out} (${targets.length} entries removed).`);
  }
}
