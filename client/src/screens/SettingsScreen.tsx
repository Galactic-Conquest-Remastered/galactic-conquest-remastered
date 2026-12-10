// App settings (BF II Options layout from Campaign settings): Audio (volume sliders), Video (window mode, frame rate limit, high fidelity planets) and Game (Battlefront II window).
import { Fragment, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  DEFAULT_GAME_WINDOW_SETTINGS,
  getGameWindowSettings,
  setGameWindowSettings,
  subscribeGameWindowSettings,
} from "../app/gameWindowSettings.js";
import {
  DEFAULT_WINDOW_MODE,
  getWindowMode,
  setWindowMode,
  subscribeWindowMode,
  type WindowMode,
} from "../app/appWindowMode.js";
import {
  DEFAULT_FRAME_RATE_LIMIT,
  FrameRateChoices,
  FrameRateSetting,
  useFrameRateSetting,
} from "../app/FrameRateSetting.js";
import {
  DEFAULT_HIGH_FIDELITY_PLANETS,
  getHighFidelityPlanets,
  setHighFidelityPlanets,
  subscribeHighFidelityPlanets,
} from "../app/highFidelityPlanets.js";
import { galaxyStyle, type GalaxyStyle } from "../app/galaxyStyle.js";
import { getPlayerDisplayName } from "../campaigns.js";
import { StageViewport } from "../StageViewport.js";
import { UserRoundIcon } from "../ui/icons.js";
import { useCardTransit } from "../ui/CardBurst.js";
import { playClickSound, playHoverSound } from "../ui/sounds.js";
import { effectsVolume, masterVolume, musicVolume, type VolumeSetting } from "../ui/volume.js";
import { Segment, SettingRow, Slider, Stepper } from "./CampaignSettingsScreen.js";
import "./CampaignSettingsScreen.css";
import "./SettingsScreen.css";

// The Audio group's sliders, top to bottom.
const VOLUME_ROWS: { id: string; setting: VolumeSetting }[] = [
  { id: "masterVolume", setting: masterVolume },
  { id: "musicVolume", setting: musicVolume },
  { id: "effectsVolume", setting: effectsVolume },
];

const HELP: Record<string, { title: string; body: string; facts: [string, string][] }> = {
  masterVolume: {
    title: "Master volume",
    body: "Scales the app's music and sound effects. Battlefront II keeps its own volume.",
    facts: [["Default", `${masterVolume.defaultValue}%`]],
  },
  musicVolume: {
    title: "Music",
    body: "Menu, galaxy map and battle music. Music is silent while the window is not focused.",
    facts: [["Default", `${musicVolume.defaultValue}%`]],
  },
  effectsVolume: {
    title: "Sound effects",
    body: "Menu clicks, galaxy map effects and battle result stingers.",
    facts: [["Default", `${effectsVolume.defaultValue}%`]],
  },
  windowMode: {
    title: "Window mode",
    body: "Windowed keeps the title bar. Borderless fills the screen above the taskbar. Fullscreen covers the whole screen.",
    facts: [["Default", "Windowed"]],
  },
  frameRate: {
    title: "Frame rate limit",
    body: "Caps how often the galaxy map redraws. A lower limit uses less GPU power. The highest choice is your display's refresh rate.",
    facts: [["Default", "Display refresh rate"]],
  },
  highFidelityPlanets: {
    title: "High fidelity planets",
    body: "Draws a sharper surface on the planet the camera is close to, and the soft blue haze toward each planet's edge. Off keeps every planet at map detail without the haze, and skips that GPU work every frame and while zooming in.",
    facts: [["Default", "On"]],
  },
  galaxyStyle: {
    title: "Galaxy core",
    body: "Plain draws a soft glowing core. Detailed adds a dense crowd of stars, dust lanes spiraling into the center, and a white-gold glow. Stars keeps the plain glow and adds the crowd of stars as you zoom in. Plain skips that GPU work every frame.",
    facts: [["Default", "Detailed"]],
  },
  autoMaximize: {
    title: "Auto maximize",
    body: "Brings Battlefront II to the front when a battle starts.",
    facts: [["Default", "On"]],
  },
  autoMinimize: {
    title: "Auto minimize",
    body: "Minimizes Battlefront II and returns to the galaxy map when a battle ends.",
    facts: [["Default", "On"]],
  },
};

type GroupId = "audio" | "video" | "game";

// Left-column groups, each with the row focused when it opens.
const GROUPS: { id: GroupId; label: string; focus: string }[] = [
  { id: "audio", label: "Audio", focus: "masterVolume" },
  { id: "video", label: "Video", focus: "windowMode" },
  { id: "game", label: "Game", focus: "autoMaximize" },
];

const WINDOW_ROWS = ["autoMaximize", "autoMinimize"] as const;

const OFF_ON_OPTIONS = [
  { id: "off", label: "Off" },
  { id: "on", label: "On" },
];

const GALAXY_STYLE_OPTIONS: { id: GalaxyStyle; label: string }[] = [
  { id: "plain", label: "Plain" },
  { id: "detailed", label: "Detailed" },
  { id: "stars", label: "Stars" },
];

const WINDOW_MODE_OPTIONS: { id: WindowMode; label: string }[] = [
  { id: "windowed", label: "Windowed" },
  { id: "borderless", label: "Borderless" },
  { id: "fullscreen", label: "Fullscreen" },
];

type SettingsScreenProps = {
  /** Crumb steps between "Galactic Conquest" and the bold "Settings". */
  crumbs?: string[];
  /** Over the galaxy map: blurred wash behind, portaled to the top stage. */
  overlay?: boolean;
  onBack: () => void;
};

// One volume row bound to its saved slider.
function VolumeRow({ id, setting, focus, onFocus }: { id: string; setting: VolumeSetting; focus: string; onFocus: (id: string) => void }) {
  const value = useSyncExternalStore(setting.subscribe, setting.get);
  return (
    <SettingRow id={id} label={HELP[id].title} focus={focus} onFocus={onFocus}>
      <Slider min={0} max={100} value={value} suffix="%" onChange={setting.set} />
    </SettingRow>
  );
}

// Frame rate limit stepper over the choices this monitor allows; re-reads the monitor when shown.
function FrameRateRow({ focus, onFocus }: { focus: string; onFocus: (id: string) => void }) {
  const state = useFrameRateSetting();
  const choices = FrameRateChoices.instance;
  const options = choices.options(state.refreshHz);
  const index = options.indexOf(choices.effective(state));
  const step = (by: number) => FrameRateSetting.instance.set(options[index + by]);
  useEffect(() => void FrameRateSetting.instance.refresh(), []);
  return (
    <SettingRow id="frameRate" label={HELP.frameRate.title} focus={focus} onFocus={onFocus}>
      <Stepper
        value={choices.label(options[index], state.refreshHz)}
        onPrev={() => step(-1)}
        onNext={() => step(1)}
        prevDisabled={index === 0}
        nextDisabled={index === options.length - 1}
      />
    </SettingRow>
  );
}

// Live Battlefront II window choices.
function useGameWindowSettings() {
  return useSyncExternalStore(subscribeGameWindowSettings, getGameWindowSettings);
}

// Settings screen with group list, rows, help pane, and Back / Reset to defaults.
export function SettingsScreen({ crumbs = [], overlay = false, onBack }: SettingsScreenProps) {
  const { backThen } = useCardTransit();
  const gameWindow = useGameWindowSettings();
  const windowMode = useSyncExternalStore(subscribeWindowMode, getWindowMode);
  const highFidelityPlanets = useSyncExternalStore(subscribeHighFidelityPlanets, getHighFidelityPlanets);
  const style = useSyncExternalStore(galaxyStyle.subscribe, galaxyStyle.get);
  const [group, setGroup] = useState<GroupId>("audio");
  const [focus, setFocus] = useState("masterVolume");
  const help = HELP[focus] ?? HELP.masterVolume;
  const back = () => (overlay ? (playClickSound("soft"), onBack()) : backThen(onBack));

  useEffect(() => {
    // Escape backs out like Back, ahead of the map's own Escape handler.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      back();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  const frame = (
    <div className="cs-frame" data-card-root="">
      <div className="menu-chrome">
        <div className="cs-prof menu-enter-fade">
          <span className="cs-av" aria-hidden="true">
            <UserRoundIcon size={20} />
          </span>
          <span className="cs-nm">{getPlayerDisplayName()}</span>
        </div>
        <div className="cs-crumb menu-enter-fade" style={{ animationDelay: "40ms" }}>
          Galactic Conquest
          {crumbs.map((part) => (
            <Fragment key={part}>
              <i>/</i>
              {part}
            </Fragment>
          ))}
          <i>/</i>
          <b>Settings</b>
        </div>

        <div className="cs-side menu-enter-fade" style={{ animationDelay: "60ms" }}>
          <div className="cs-side-sec">
            <div className="cs-side-hd">Settings</div>
            <div className="cs-groups" role="tablist" aria-label="Settings">
              {GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  aria-selected={g.id === group}
                  className={`cs-g${g.id === group ? " is-on" : ""}`}
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    setGroup(g.id);
                    setFocus(g.focus);
                  }}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="cs-box menu-enter-fade" style={{ animationDelay: "120ms" }}>
          <div key={group} className="cs-box-scroll">
            {group === "audio" ? (
              <>
                <div className="cs-sec">Volume</div>
                {VOLUME_ROWS.map((row) => (
                  <VolumeRow key={row.id} id={row.id} setting={row.setting} focus={focus} onFocus={setFocus} />
                ))}
              </>
            ) : group === "video" ? (
              <>
                <div className="cs-sec">Display</div>
                <SettingRow id="windowMode" label={HELP.windowMode.title} focus={focus} onFocus={setFocus}>
                  <Segment value={windowMode} options={WINDOW_MODE_OPTIONS} onChange={setWindowMode} />
                </SettingRow>
                <div className="cs-sec">Performance</div>
                <FrameRateRow focus={focus} onFocus={setFocus} />
                <SettingRow id="highFidelityPlanets" label={HELP.highFidelityPlanets.title} focus={focus} onFocus={setFocus}>
                  <Segment
                    value={highFidelityPlanets ? "on" : "off"}
                    options={OFF_ON_OPTIONS}
                    onChange={(v) => setHighFidelityPlanets(v === "on")}
                  />
                </SettingRow>
                <SettingRow id="galaxyStyle" label={HELP.galaxyStyle.title} focus={focus} onFocus={setFocus}>
                  <Segment value={style} options={GALAXY_STYLE_OPTIONS} onChange={galaxyStyle.set} />
                </SettingRow>
              </>
            ) : (
              <>
                <div className="cs-sec">Battlefront II window</div>
                {WINDOW_ROWS.map((id) => (
                  <SettingRow key={id} id={id} label={HELP[id].title} focus={focus} onFocus={setFocus}>
                    <Segment
                      value={gameWindow[id] ? "on" : "off"}
                      options={OFF_ON_OPTIONS}
                      onChange={(v) => setGameWindowSettings({ [id]: v === "on" })}
                    />
                  </SettingRow>
                ))}
              </>
            )}
          </div>
        </div>

        <aside className="cs-help menu-enter-fade" style={{ animationDelay: "180ms" }}>
          <div className="cs-help-pane">
            <div className="cs-aur">{help.title}</div>
            <h2>{help.title}</h2>
            <p>{help.body}</p>
            <div className="cs-hk">
              {help.facts.map(([k, v]) => (
                <div key={k}>
                  <span>{k}</span>
                  {v}
                </div>
              ))}
            </div>
          </div>
        </aside>

        <div className="cs-acts">
          <button type="button" className="cs-btn" onMouseEnter={playHoverSound} onClick={back}>
            Back
          </button>
          <button
            type="button"
            className="cs-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              VOLUME_ROWS.forEach(({ setting }) => setting.set(setting.defaultValue));
              setGameWindowSettings(DEFAULT_GAME_WINDOW_SETTINGS);
              setWindowMode(DEFAULT_WINDOW_MODE);
              FrameRateSetting.instance.set(DEFAULT_FRAME_RATE_LIMIT);
              setHighFidelityPlanets(DEFAULT_HIGH_FIDELITY_PLANETS);
              galaxyStyle.set(galaxyStyle.defaultValue);
            }}
          >
            Reset to defaults
          </button>
        </div>
      </div>
    </div>
  );

  if (!overlay) return frame;
  // Full-window wash and blur (letterbox bands included) with its own stage, so the map stays mounted underneath.
  return createPortal(
    <div className="set-overlay">
      <StageViewport>{frame}</StageViewport>
    </div>,
    document.body,
  );
}
