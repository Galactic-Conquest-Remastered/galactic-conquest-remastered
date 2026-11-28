// Battlefront II centered Victory/Defeat (and white Inaction) EOR stinger with animated backdrop blur and outro shrink/pop-out.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { playDefeatSound, playVictorySound } from "../../ui/sounds";

const VICTORY_TITLE = "VICTORY";
const DEFEAT_TITLE = "DEFEAT";
const INACTION_TITLE = "INACTION";
/** Scattered pop-in letter ranks matching BF2's Victory (`V` & `T` lead) and Defeat pacing. */
const VICTORY_ORDER = [0, 3, 6, 1, 5, 2, 4] as const;
const DEFEAT_ORDER = [0, 3, 5, 1, 4, 2] as const;
const BANNER_TTL_MS = 2600;

export type OutcomeTone = "victory" | "defeat" | "inaction";

type OutcomeBannerProps = {
  tone?: OutcomeTone;
  /** Headline override (e.g. "Campaign victory"); defaults to VICTORY / DEFEAT / INACTION. */
  title?: string;
  factionName: string;
  onDismiss?: () => void;
};

// Deterministic pseudo-random reveal order for non-space characters in a string.
function charRevealRanks(text: string): number[] {
  const letters: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== " ") letters.push(i);
  }
  const scored = letters.map((idx, pos) => ({
    idx,
    key: (idx * 37 + pos * 17 + text.length * 13) % 97,
  }));
  scored.sort((a, b) => a.key - b.key || a.idx - b.idx);
  const rank = new Array<number>(text.length).fill(-1);
  scored.forEach((entry, order) => {
    rank[entry.idx] = order;
  });
  return rank;
}

// The headline a tone shows without an override.
function defaultTitle(tone: OutcomeTone): string {
  if (tone === "defeat") return DEFEAT_TITLE;
  return tone === "inaction" ? INACTION_TITLE : VICTORY_TITLE;
}

// Plays BF2's centered Victory/Defeat bar-split, pop-in/out text, blur, and stinger SFX.
export function VictoryBanner({
  tone = "victory",
  title: titleOverride,
  factionName,
  onDismiss,
}: OutcomeBannerProps) {
  const title = titleOverride?.toUpperCase() ?? defaultTitle(tone);
  const order = useMemo<readonly number[]>(() => {
    if (!titleOverride && tone !== "inaction") return tone === "defeat" ? DEFEAT_ORDER : VICTORY_ORDER;
    // Custom headline: scatter-reveal letters in a deterministic order (spaces skipped).
    return charRevealRanks(title);
  }, [titleOverride, tone, title]);
  const upperFaction = factionName.toUpperCase();
  const factionRanks = useMemo(() => charRevealRanks(upperFaction), [upperFaction]);
  const letterCount = useMemo(
    () => Math.max(1, factionRanks.filter((r) => r >= 0).length),
    [factionRanks],
  );
  const factionRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const [halfGapPx, setHalfGapPx] = useState(110);

  useLayoutEffect(() => {
    const el = factionRef.current;
    if (!el) return;
    setHalfGapPx(Math.min(240, Math.ceil(el.offsetWidth / 2) + 16));
  }, [upperFaction]);

  // Inaction uses the victory stinger.
  useEffect(() => {
    if (tone === "defeat") playDefeatSound();
    else playVictorySound();
  }, [tone]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      dismissRef.current?.();
    }, BANNER_TTL_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const titleMaxRank = title.length - 1;
  const factionMaxRank = Math.max(1, letterCount - 1);

  return (
    <div
      className={`vct-overlay vct-overlay--${tone}`}
      role={tone === "defeat" ? "alert" : "status"}
      aria-label={`${title}: ${upperFaction}`}
    >
      <div className="vct-backdrop" aria-hidden="true" />
      <article
        className={`vct-wrap vct-wrap--${tone}`}
        style={{ ["--vct-half-gap" as string]: `${halfGapPx}px` } as CSSProperties}
      >
        <div className="vct-stage">
          <div className="vct-glow" aria-hidden="true" />
          <div className="vct-top-wrap" aria-hidden="true">
            <div className="vct-bar vct-bar--top" />
          </div>

          <h2 className="vct-title" aria-label={title}>
            {title.split("").map((ch, idx) => {
              const rank = order[idx] ?? idx;
              const invRank = titleMaxRank - rank;
              return (
                <span
                  key={idx}
                  className="vct-char"
                  style={
                    {
                      ["--vct-d" as string]: `${440 + rank * 48}ms`,
                      ["--vct-out" as string]: `${1880 + invRank * 38}ms`,
                    } as CSSProperties
                  }
                >
                  {ch === " " ? " " : ch}
                </span>
              );
            })}
          </h2>

          <div className="vct-bot-wrap">
            <div className="vct-bar vct-bar--bot-full" aria-hidden="true" />
            <div className="vct-bot-split" aria-hidden="true">
              <div className="vct-half vct-half--l" />
              <div className="vct-half vct-half--r" />
            </div>
            <div className="vct-faction" ref={factionRef} aria-label={upperFaction}>
              {upperFaction.split("").map((ch, idx) =>
                ch === " " ? (
                  <span key={idx} className="vct-fsp" aria-hidden="true">
                    {" "}
                  </span>
                ) : (
                  <span
                    key={idx}
                    className="vct-fchar"
                    style={
                      {
                        ["--vct-d" as string]: `${
                          900 + Math.round((factionRanks[idx] / factionMaxRank) * 240)
                        }ms`,
                        ["--vct-out" as string]: `${
                          1850 +
                          Math.round(
                            ((factionMaxRank - factionRanks[idx]) / factionMaxRank) * 220,
                          )
                        }ms`,
                      } as CSSProperties
                    }
                  >
                    {ch}
                  </span>
                ),
              )}
            </div>
          </div>
        </div>
      </article>
    </div>
  );
}

/** Shared centered BF2 EOR stinger export for battle and campaign outcomes. */
export const OutcomeBanner = VictoryBanner;
