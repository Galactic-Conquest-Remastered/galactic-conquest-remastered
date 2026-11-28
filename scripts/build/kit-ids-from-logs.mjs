// Merges the kit ids Kyber.dll logged ("[GCKitLim] kit <path> ... Identifier=0x.. ... GameplayIdentifier=0x..") into gc-kit-ids.txt.
// Usage: node scripts/build/kit-ids-from-logs.mjs [logDir]. Existing rows are kept; a path keeps its first ids.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const logDir = process.argv[2] ?? join(process.env.APPDATA ?? "", "ArmchairDevelopers", "Kyber", "Logs");
const table = new URL("../../content/factions/gc-kit-ids.txt", import.meta.url);
const header = [
  "# Kit asset path, kit Identifier, Gameplay Identifier (hex). Read by Kyber.dll for kits not loaded when the spawn screen opens.",
  "# Regenerate: node scripts/build/kit-ids-from-logs.mjs",
];
const line = /\[GCKitLim\] kit (\S+) type=\S+ Identifier=0x([0-9a-f]+) Gameplay=\S+ GameplayIdentifier=0x([0-9a-f]+)/g;

// Rows already in the table, keyed by lowercase path.
function readTable() {
  const rows = new Map();
  if (!existsSync(table)) return rows;
  for (const text of readFileSync(table, "utf8").split(/\r?\n/)) {
    const [path, kit, gameplay] = text.trim().split(/\s+/);
    if (path && !path.startsWith("#") && kit) rows.set(path.toLowerCase(), `${path} ${kit} ${gameplay ?? "0"}`);
  }
  return rows;
}

// Adds every logged kit the table does not have yet; returns how many were added.
function mergeLogs(rows) {
  let added = 0;
  for (const name of readdirSync(logDir).filter((file) => /^kyber_.*\.log$/.test(file)).sort()) {
    for (const [, path, kit, gameplay] of readFileSync(join(logDir, name), "utf8").matchAll(line)) {
      if (rows.has(path.toLowerCase())) continue;
      rows.set(path.toLowerCase(), `${path} 0x${kit} 0x${gameplay}`);
      added++;
    }
  }
  return added;
}

const rows = readTable();
const added = mergeLogs(rows);
const body = [...rows.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
writeFileSync(table, [...header, ...body, ""].join("\n"));
console.log(`gc-kit-ids.txt: ${rows.size} kits (${added} new)`);
