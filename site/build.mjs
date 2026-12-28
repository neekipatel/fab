#!/usr/bin/env node
// Regenerates the isometric scenes inside the site's HTML. Zero dependencies.
//
//   node site/build.mjs           rewrite the pages in place
//   node site/build.mjs --check   change nothing; exit 1 if a page is out of date
//
// A page marks each scene with a pair of comments, and everything between them is replaced:
//   <!-- scene:floor: ... -->        ...        <!-- /scene:floor -->
// The scenes are drawn by site/scenes/<name>.mjs. Edit those, never the SVG in the page.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeupScene } from './scenes/closeup.mjs';
import { floorScene } from './scenes/floor.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENES = { floor: floorScene, closeup: closeupScene };

/** The pages that carry scenes, relative to site/. */
export const PAGES = ['public/index.html', 'social.html'];

const BLOCK = /<!-- scene:([a-z]+)\b[^>]*-->\n(?:[\s\S]*?\n)?<!-- \/scene:\1 -->/g;

/** The page with every scene block regenerated. */
export function buildPage(html) {
  return html.replace(BLOCK, (_, name) => {
    if (!SCENES[name]) throw new Error(`unknown scene "${name}"; expected one of ${Object.keys(SCENES).join(', ')}`);
    const note = `generated from site/scenes/${name}.mjs by node site/build.mjs; do not edit by hand`;
    return `<!-- scene:${name}: ${note} -->\n${SCENES[name]()}\n<!-- /scene:${name} -->`;
  });
}

function main(argv) {
  const check = argv.includes('--check');
  const stale = [];
  for (const page of PAGES) {
    const file = path.join(HERE, page);
    const html = readFileSync(file, 'utf8');
    const built = buildPage(html);
    if (built === html) continue;
    stale.push(`site/${page}`);
    if (!check) writeFileSync(file, built);
  }
  if (check && stale.length) {
    console.error(`Out of date: ${stale.join(', ')}. Run node site/build.mjs.`);
    return 1;
  }
  console.log(stale.length ? `Rebuilt ${stale.join(', ')}.` : 'Every scene is up to date.');
  return 0;
}

// Run only as a CLI, also through a symlink; importing the module (the tests do) runs nothing.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
