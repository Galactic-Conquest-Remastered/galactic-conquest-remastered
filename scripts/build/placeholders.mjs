// Optional art, sound and video listed in assets.json: fills gaps with placeholders, removes them, reports them.
//   node scripts/build/placeholders.mjs create          copy a placeholder to every missing asset (never overwrites)
//   node scripts/build/placeholders.mjs remove          delete the assets that are still placeholders
//   node scripts/build/placeholders.mjs check           list missing assets and placeholders
//   node scripts/build/placeholders.mjs release-check   fail when an asset is missing or still a placeholder
//   node scripts/build/placeholders.mjs docs            rewrite ASSETS.md from assets.json
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
export const CREATE_COMMAND = "npm run assets:placeholders";

// Every optional asset, grouped as in assets.json.
function groups() {
  return JSON.parse(readFileSync(join(HERE, "assets.json"), "utf8")).groups;
}

// Every optional asset as { path, use, template? }.
function assets() {
  return groups().flatMap((group) => group.files);
}

// The stand-in file for one asset: by its extension, or the see-through one where the entry asks for it.
function templateFor(asset) {
  const suffix = asset.template ? `-${asset.template}` : "";
  return join(HERE, "placeholders", `placeholder${suffix}${extname(asset.path)}`);
}

// True when the asset's file is byte for byte its placeholder.
function isPlaceholder(asset) {
  const file = join(ROOT, asset.path);
  return existsSync(file) && readFileSync(file).equals(readFileSync(templateFor(asset)));
}

/** Paths of the listed assets that have no file at all. */
export function missingAssets() {
  return assets().filter((asset) => !existsSync(join(ROOT, asset.path))).map((asset) => asset.path);
}

/** Paths of the listed assets that are still placeholders. */
export function placeholderAssets() {
  return assets().filter(isPlaceholder).map((asset) => asset.path);
}

// Copies a placeholder to every missing asset; existing files are left alone.
function create() {
  const wanted = assets().filter((asset) => !existsSync(join(ROOT, asset.path)));
  for (const asset of wanted) {
    const file = join(ROOT, asset.path);
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(templateFor(asset), file);
  }
  console.log(`Created ${wanted.length} placeholder(s). See ASSETS.md to add your own files.`);
}

// Deletes the assets that are still placeholders; a replaced file no longer matches and stays.
function remove() {
  const found = assets().filter(isPlaceholder);
  for (const asset of found) rmSync(join(ROOT, asset.path));
  console.log(`Removed ${found.length} placeholder(s).`);
}

// Prints a count and the first few paths under a heading.
function list(heading, paths) {
  console.log(`${heading}: ${paths.length}`);
  for (const path of paths.slice(0, 10)) console.log(`  ${path}`);
  if (paths.length > 10) console.log(`  ... and ${paths.length - 10} more`);
}

// Lists what is missing and what is a placeholder.
function check() {
  const missing = missingAssets();
  list("Missing assets", missing);
  list("Placeholders", placeholderAssets());
  if (missing.length > 0) console.log(`Run \`${CREATE_COMMAND}\` to fill the gaps.`);
}

// Stops a release that would ship a gap or a placeholder.
function releaseCheck() {
  const missing = missingAssets();
  const placeholders = placeholderAssets();
  if (missing.length === 0 && placeholders.length === 0) return console.log("All listed assets are real files.");
  list("Missing assets", missing);
  list("Placeholders", placeholders);
  console.error("A release needs every asset. Add the real files (see ASSETS.md).");
  process.exitCode = 1;
}

// Rewrites ASSETS.md so its tables match assets.json.
function docs() {
  const intro = [
    "# Assets",
    "",
    "Art, sound and video that aren't covered by this project's license. They are not in the repository.",
    "",
    "## Placeholders",
    "",
    "```",
    CREATE_COMMAND,
    "```",
    "",
    "Fills in anything missing. Nothing gets overwritten.",
    "",
    "- `npm run assets:check`: list what's missing or still a placeholder.",
    "- `npm run assets:clean`: delete placeholders. Your own files stay.",
    "",
    "## Your own files",
    "",
    "Drop a file at a path below, same name and format. Only use things you have the right to use.",
    "",
    "Music goes in `client/src/assets/music/<menu|ambient|battle>/<factions or any>/` as `.ogg`.",
    "",
    "The installer build needs every file below to be real. The EraLock mods in `mods/frosty/` have no placeholders.",
  ];
  const tables = groups().flatMap((group) => [
    "",
    `## ${group.title}`,
    "",
    "| File | Used for |",
    "|---|---|",
    ...group.files.map((file) => `| \`${file.path}\` | ${file.use} |`),
  ]);
  writeFileSync(join(ROOT, "ASSETS.md"), [...intro, ...tables, ""].join("\n"));
  console.log("Wrote ASSETS.md");
}

const COMMANDS = { create, remove, check, "release-check": releaseCheck, docs };

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const command = COMMANDS[process.argv[2]];
  if (command) command();
  else {
    console.error(`Usage: node scripts/build/placeholders.mjs ${Object.keys(COMMANDS).join("|")}`);
    process.exitCode = 1;
  }
}
