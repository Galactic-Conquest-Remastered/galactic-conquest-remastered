// Holds the first paint until the web fonts are ready, so text never flashes in a fallback font and swaps.

const FACES = [
  '400 16px "Roboto Condensed"',
  '500 16px "Roboto Condensed"',
  '700 16px "Roboto Condensed"',
  '400 16px Roboto',
  '500 16px Roboto',
  "400 16px Aurebesh",
];

/** Resolves once the app fonts are loaded, or after `timeoutMs` so a slow or offline network cannot block startup. */
export async function waitForFonts(timeoutMs = 2000): Promise<void> {
  if (!("fonts" in document)) return;
  const loaded = Promise.all(FACES.map((face) => document.fonts.load(face))).catch(() => undefined);
  const timeout = new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs));
  await Promise.race([loaded, timeout]);
}
