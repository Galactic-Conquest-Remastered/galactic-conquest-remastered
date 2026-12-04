import { promises as fs } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import process from "node:process";
import { CREATE_COMMAND, missingAssets } from "../scripts/build/placeholders.mjs";
import { MUSIC_LIST_FILE, musicListJson } from "../scripts/build/gameAssets.mjs";
const host = process.env.TAURI_DEV_HOST;

const sharedRoot = path.resolve(__dirname, "src/shared").replace(/\\/g, "/");

/** Fails the client build when the shared code pulls Node builtins into the browser graph. */
function forbidSharedNodeExternalization(): Plugin {
  return {
    name: "forbid-shared-node-externalization",
    enforce: "pre",
    configResolved(config) {
      const warn = config.logger.warn.bind(config.logger);
      config.logger.warn = (msg, options) => {
        const text = typeof msg === "string" ? msg : String(msg);
        const fromShared =
          text.includes(sharedRoot) ||
          text.includes("src/shared") ||
          text.includes("src\\shared");
        if (
          fromShared &&
          text.includes("externalized for browser compatibility") &&
          /node:/.test(text)
        ) {
          throw new Error(
            `Client bundle must not import Node-only shared modules: ${text}`,
          );
        }
        warn(msg, options);
      };
    },
    generateBundle(_outputOptions, bundle) {
      const nodeImportPattern =
        /(?:from\s+|import\s*\(\s*)["']node:[^"']+["']|__vite_browser_external/;
      for (const item of Object.values(bundle)) {
        if (item.type !== "chunk") continue;
        const touchesShared = item.moduleIds.some((id) =>
          id.replace(/\\/g, "/").includes("/src/shared/"),
        );
        if (!touchesShared) continue;
        if (nodeImportPattern.test(item.code)) {
          throw new Error(
            `Client chunk ${item.fileName} bundled shared code with Node builtins (check @shared imports).`,
          );
        }
      }
    },
  };
}

/** Says how to fill missing asset files, which would otherwise show as broken pictures and silent sounds. */
function reportMissingAssets(): Plugin {
  return {
    name: "report-missing-assets",
    buildStart() {
      const missing = missingAssets();
      if (missing.length === 0) return;
      console.warn(
        `\n[assets] ${missing.length} asset file(s) are missing, for example ${missing[0]}.\n` +
          `[assets] Run \`${CREATE_COMMAND}\` from the repository root to create placeholders. See ASSETS.md.\n`,
      );
    },
  };
}

/** Dev server only: answers the game-assets music list from the folder as it is now, so added tracks need no rebuild. */
function devMusicList(): Plugin {
  return {
    name: "dev-music-list",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(`/game-assets/${MUSIC_LIST_FILE}`, (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.end(musicListJson());
      });
    },
  };
}

const galaxiesDir = path.resolve(__dirname, "../content/galaxies");
const galaxyDefaultsFile = path.resolve(__dirname, "../content/galaxy-defaults.json");
const GALAXY_ID = /^[a-z0-9][a-z0-9-]*$/;

/** Reads a small JSON request body. */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (typeof parsed !== "object" || parsed === null) throw new Error("Body must be a JSON object.");
  return parsed as Record<string, unknown>;
}

/** Path of a built-in galaxy file, after checking the id is a plain slug. */
function builtInGalaxyFile(id: unknown): string {
  if (typeof id !== "string" || !GALAXY_ID.test(id)) throw new Error("Invalid galaxy id.");
  return path.join(galaxiesDir, `${id}.galaxy.json`);
}

/** Dev server only: writes or deletes built-in galaxy files in content/galaxies for the map editor's dev tools. */
function devBuiltInGalaxies(): Plugin {
  return {
    name: "dev-built-in-galaxies",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__dev/built-in-galaxies", (req, res) => {
        // Answers one write or delete request with JSON.
        const handle = async (): Promise<void> => {
          if (req.method !== "POST") throw new Error("POST only.");
          const body = await readJsonBody(req);
          const file = builtInGalaxyFile(body.id);
          if (req.url === "/write") {
            if (typeof body.json !== "string") throw new Error("Missing galaxy JSON.");
            const galaxy = JSON.parse(body.json) as { id?: unknown };
            if (galaxy.id !== body.id) throw new Error("Galaxy id does not match its file name.");
            await fs.writeFile(file, `${JSON.stringify(galaxy, null, 2)}\n`, "utf8");
          } else if (req.url === "/delete") {
            const defaults = JSON.parse(await fs.readFile(galaxyDefaultsFile, "utf8")) as { galaxyId?: string };
            if (defaults.galaxyId === body.id) throw new Error("The default galaxy cannot be deleted.");
            await fs.unlink(file);
          } else {
            throw new Error("Unknown action.");
          }
        };
        handle().then(
          () => {
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true }));
          },
          (err: unknown) => {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          },
        );
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [reportMissingAssets(), forbidSharedNodeExternalization(), devMusicList(), devBuiltInGalaxies(), react()],
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "src/shared"),
      "@content": path.resolve(__dirname, "../content"),
    },
  },
  optimizeDeps: {
    exclude: ["@serenity-kit/opaque"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
