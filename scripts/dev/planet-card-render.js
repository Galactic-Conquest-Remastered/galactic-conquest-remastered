// Planet card art renderer, run in the dev page's console (http://localhost:1420/?screen=match&mock=1, re-run after
// every reload). Defines window.__card4k(look, opts): bakes the look with octaveBoost (its recipe's card-only code),
// renders 7680x3750, downsamples to 3840x1875 over seeded stars and POSTs card-<look>-<suffix>.png to a local
// receiver on 127.0.0.1:8765 (any server that saves the POST body under the request path). Convert to webp
// (quality 92) into client/game-assets/planet-cards/<look>.webp and bump ART_REV in PlanetPanelWarmup.ts.
// window.__cardLook(look) renders with CARD_OVERRIDES, the recipe values used only for card art.
(async () => {
  const src = await (await fetch("/src/galaxy/planets/planetThumbnails.tsx")).text();
  const T = await import(src.match(/from ["']([^"']*\/three\.js[^"']*)["']/)[1]);
  const bpSrc = await (await fetch("/src/galaxy/planets/BakedPlanet.tsx")).text();
  const fiber = await import(bpSrc.match(/["']([^"']*@react-three_fiber\.js[^"']*)["']/)[1]);
  const { PlanetBaker } = await import(src.match(/from ["']([^"']*PlanetBaker[^"']*)["']/)[1]);
  const { createPlanetMaterials } = await import(src.match(/from ["']([^"']*planetShaders[^"']*)["']/)[1]);
  const { recipeForLook } = await import(src.match(/from ["']([^"']*recipes[^"']*)["']/)[1]);
  while (fiber._roots.size === 0) await new Promise((r) => setTimeout(r, 50));
  const gl = [...fiber._roots.values()][0].store.getState().gl;
  // Seeded star backdrop shared by every card.
  function stars(W, H) {
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const x = c.getContext("2d"); x.fillStyle = "#000"; x.fillRect(0, 0, W, H);
    let s = 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 2600; i++) {
      const px = r() * W, py = r() * H, b = Math.pow(r(), 6), sz = 0.6 + b * 2.2, t = r();
      x.fillStyle = `rgba(${t < 0.3 ? 200 : 255},${t < 0.3 ? 220 : t > 0.85 ? 225 : 245},${t > 0.85 ? 200 : 255},${0.15 + b * 0.75})`;
      x.beginPath(); x.arc(px, py, sz, 0, 7); x.fill();
    }
    return c;
  }
  window.__card4k = async (look, { W = 3840, H = 1875, SS = 2, bakeScale = 4, boost = 3, suffix = "4k", pos = [-1.35, 2.1, 2.9], fov = 17.4, off = 0.42, patch = {} } = {}) => {
    const w = W * SS, h = H * SS;
    const base = recipeForLook(look);
    const recipe = { ...base, ...patch, atmosphere: { ...base.atmosphere, ...(patch.atmosphere || {}) }, clouds: { ...base.clouds, ...(patch.clouds || {}) }, lights: { ...base.lights, ...(patch.lights || {}) } };
    await PlanetBaker.instance.prepare(gl, recipe);
    const seed = recipe.defaultSeed ?? 0.42;
    const bake = PlanetBaker.instance.acquire(gl, recipe, seed, bakeScale, { octaveBoost: boost });
    const target = new T.WebGLRenderTarget(w, h, { depthBuffer: true });
    const m = createPlanetMaterials(gl, recipe, bake);
    const scene = new T.Scene(), g = new T.Group();
    g.rotation.set(-recipe.axisTilt, 0, -0.05);
    const sg = new T.SphereGeometry(1, 768, 512), hg = new T.SphereGeometry(recipe.atmosphere.top, 512, 384);
    const sm = new T.Mesh(sg, m.surface); sm.rotation.y = seed * Math.PI * 2;
    g.add(sm, new T.Mesh(hg, m.halo)); scene.add(g);
    const cam = new T.PerspectiveCamera(fov, W / H, 0.1, 50);
    cam.position.set(...pos); cam.lookAt(0, 0, 0);
    cam.setViewOffset(w, h, 0, -h * off, w, h);
    gl.setRenderTarget(target); gl.setClearColor(0x000000, 0); gl.clear(); gl.render(scene, cam);
    const px = new Uint8Array(w * h * 4); gl.readRenderTargetPixels(target, 0, 0, w, h, px);
    gl.setRenderTarget(null); gl.setClearColor(0x000000, 1);
    target.dispose(); sg.dispose(); hg.dispose(); m.surface.dispose(); m.halo.dispose(); PlanetBaker.instance.release(bake);
    const st = stars(w, h).getContext("2d").getImageData(0, 0, w, h).data;
    const id = new ImageData(w, h), d = id.data;
    for (let y = 0; y < h; y++) {
      const sr = (h - 1 - y) * w * 4, dr = y * w * 4;
      for (let i = 0; i < w * 4; i += 4) {
        const k = 1 - Math.min(1, (px[sr + i + 3] / 255) * 1.5);
        d[dr + i] = Math.min(255, px[sr + i] + st[dr + i] * k);
        d[dr + i + 1] = Math.min(255, px[sr + i + 1] + st[dr + i + 1] * k);
        d[dr + i + 2] = Math.min(255, px[sr + i + 2] + st[dr + i + 2] * k);
        d[dr + i + 3] = 255;
      }
    }
    const big = document.createElement("canvas"); big.width = w; big.height = h; big.getContext("2d").putImageData(id, 0, 0);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const cx = c.getContext("2d"); cx.imageSmoothingQuality = "high"; cx.drawImage(big, 0, 0, W, H);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    await fetch(`http://127.0.0.1:8765/card-${look}-${suffix}.png`, { method: "POST", body: new Blob([blob]) });
    return [look, blob.size];
  };
})();

// Recipe overrides for card art only: thin limb haze, lit and self-shadowed clouds (soft and part see-through on
// the city, solid with fine relief on the ocean), a tighter sun glint on the ocean, city glow in daylight.
(() => {
  const CARD_OVERRIDES = {
    gas: { atmosphere: { top: 1.03, rayleighHeight: 0.012, mieHeight: 0.006, rayleighDepth: [0.012, 0.028, 0.06], mieDepth: 0.02 } },
    city: {
      atmosphere: { top: 1.05, rayleighHeight: 0.012, rayleighDepth: [0.02, 0.035, 0.07], mieDepth: 0.03 },
      clouds: { opacity: 0.8, bump: 0.012, shadow: 0.6, height: 0.012, selfShadow: 0.5 },
      lights: { hex: "#ff8a2a", power: 1.1, day: 0.6 },
    },
    ocean: {
      clouds: { opacity: 1, bump: 0.012, bumpStep: 0.0012, shadow: 0.8, height: 0.012, selfShadow: 0.8, solidity: 3.2 },
      atmosphere: { top: 1.06, rayleighHeight: 0.012, rayleighDepth: [0.05, 0.11, 0.27] },
      ocean: { roughness: 0.22 },
    },
  };
  window.__cardLook = (look, opts = {}) => window.__card4k(look, { patch: CARD_OVERRIDES[look] ?? {}, ...opts });
})();
