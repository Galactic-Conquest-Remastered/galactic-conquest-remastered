# Client

The desktop app: Tauri 2, React, TypeScript and React Three Fiber.

- `src/`: the interface. `galaxy/` is the map, `screens/` the menus, `net/` the server connection, `mods/` mod handling.
- `src-tauri/`: the Rust shell that runs Kyber and the campaign server.
- `public/`: ship models and shop art.

The campaign server is in [`../server/`](../server/).

```text
npm install
npm run dev     # interface only, port 1420
npm run build
npm test
```

For the full desktop app, run `npm run build:tauri` from the repository root.
