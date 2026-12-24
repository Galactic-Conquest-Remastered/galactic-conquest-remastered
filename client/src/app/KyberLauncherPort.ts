// Swappable Battlefront launcher: real Tauri IPC or a mock that never starts the game.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth";
import { launchModsArgs } from "../mods/launchMods.js";
import type { ModIdentity } from "../mods/types.js";

export type KyberIdentityInfo = {
  kyberUserId: string | null;
  personaName: string | null;
};

/** Starts a Kyber match and returns the player to our window. */
export abstract class KyberLauncherPort {
  /** Joins serverId with the server mod list; `maximize` brings the game forward. The password must not be logged or stored. */
  abstract join(
    serverId: string,
    password: string,
    mods?: ModIdentity[],
    maximize?: boolean,
  ): Promise<Result<void, Error>>;

  /** Leaves the match; `minimizeGame` also parks the game and focuses the Galactic Conquest window. */
  abstract showMainWindow(minimizeGame?: boolean): Promise<Result<void, Error>>;

  /** Brings the parked game forward when `maximize` is true; returns whether Battlefront is running. */
  presentGame(_maximize = true): Promise<Result<boolean, Error>> {
    return Promise.resolve(Result.ok(true));
  }

  /** Pre-warms Battlefront in the background parked at the main menu. */
  launchMatch(_mods?: ModIdentity[]): Promise<Result<void, Error>> {
    return Promise.resolve(Result.ok(undefined));
  }

  /** Kills the running Battlefront session when a campaign ends or disconnects. */
  killGame(): Promise<Result<void, Error>> {
    return Promise.resolve(Result.ok(undefined));
  }
}

/** Reads the persona captured from kyber_cli get_token. */
export abstract class KyberIdentityPort {
  /** Returns whatever get_token printed. User id may be null. */
  abstract read(): Promise<Result<KyberIdentityInfo, Error>>;
}

/** Tauri commands kyber_join_server and show_main_window. */
export class TauriKyberLauncher extends KyberLauncherPort {
  private static _instance: TauriKyberLauncher | undefined;

  private constructor() {
    super();
  }

  /** Shared desktop launcher. */
  static get instance(): TauriKyberLauncher {
    TauriKyberLauncher._instance ??= new TauriKyberLauncher();
    return TauriKyberLauncher._instance;
  }

  /** True when invoke can reach the shell. */
  static available(): boolean {
    return isTauri();
  }

  /** Asks the shell to join. Password is an IPC argument, not a log line. */
  async join(
    serverId: string,
    password: string,
    mods?: ModIdentity[],
    maximize = true,
  ): Promise<Result<void, Error>> {
    try {
      await invoke("kyber_join_server", { serverId, password, maximize, ...launchModsArgs(mods) });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(new Error(redactPassword(errorText(error), password)));
    }
  }

  /** Asks the shell to raise Battlefront when `maximize` is true; returns whether the game is running. */
  override async presentGame(maximize = true): Promise<Result<boolean, Error>> {
    try {
      const running = await invoke<boolean>("kyber_present_game", { maximize });
      return Result.ok(running);
    } catch (error) {
      return Result.err(new Error(errorText(error)));
    }
  }

  /** Pre-warms Battlefront in the background with the campaign mod list. */
  override async launchMatch(mods?: ModIdentity[]): Promise<Result<void, Error>> {
    if (!isTauri()) return Result.ok(undefined);
    try {
      await invoke("launch_match", { ...launchModsArgs(mods) });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(new Error(errorText(error)));
    }
  }

  /** Gives the shell this PC's load list, so a battle it hosts also loads the player's client-side mods. */
  async keepOwnMods(mods: ModIdentity[]): Promise<Result<void, Error>> {
    if (!isTauri()) return Result.ok(undefined);
    try {
      await invoke("set_own_mods", { mods });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(new Error(errorText(error)));
    }
  }

  /** Kills the running Battlefront session. */
  override async killGame(): Promise<Result<void, Error>> {
    if (!isTauri()) return Result.ok(undefined);
    try {
      await invoke("kill_game");
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(new Error(errorText(error)));
    }
  }

  /** Leaves the match and, when asked, minimizes the game and hands the foreground to the main webview. */
  async showMainWindow(minimizeGame = true): Promise<Result<void, Error>> {
    try {
      await invoke("show_main_window", { minimizeGame });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(new Error(errorText(error)));
    }
  }
}

/** Tauri command kyber_identity. Does not include the account token. */
export class TauriKyberIdentity extends KyberIdentityPort {
  private static _instance: TauriKyberIdentity | undefined;

  private constructor() {
    super();
  }

  /** Shared identity reader. */
  static get instance(): TauriKyberIdentity {
    TauriKyberIdentity._instance ??= new TauriKyberIdentity();
    return TauriKyberIdentity._instance;
  }

  /** Reads the cached persona. kyberUserId is null until the CLI prints one. */
  async read(): Promise<Result<KyberIdentityInfo, Error>> {
    if (!isTauri()) {
      return Result.ok({ kyberUserId: null, personaName: null });
    }
    try {
      const value = await invoke<KyberIdentityInfo>("kyber_identity");
      return Result.ok({
        kyberUserId: value.kyberUserId,
        personaName: value.personaName,
      });
    } catch (error) {
      return Result.err(new Error(errorText(error)));
    }
  }
}

/** Identity reader for mock and browser dev, where get_token did not run. */
export class EmptyKyberIdentity extends KyberIdentityPort {
  /** No persona is available outside the desktop login. */
  async read(): Promise<Result<KyberIdentityInfo, Error>> {
    return Result.ok({ kyberUserId: null, personaName: null });
  }
}

/** Records the server id and succeeds without invoking Tauri. */
export class FakeKyberLauncher extends KyberLauncherPort {
  readonly joinedServerIds: string[] = [];
  readonly joinedMods: (ModIdentity[] | undefined)[] = [];
  showMainCount = 0;
  launchMatchCount = 0;
  killGameCount = 0;
  failMessage: string | null = null;

  /** Pretends the parked game joined. Does not keep the password. */
  async join(
    serverId: string,
    password: string,
    mods?: ModIdentity[],
  ): Promise<Result<void, Error>> {
    if (password.length === 0) {
      return Result.err(new Error("Missing join password"));
    }
    if (this.failMessage) {
      return Result.err(new Error(this.failMessage));
    }
    this.joinedServerIds.push(serverId);
    this.joinedMods.push(mods);
    return Result.ok(undefined);
  }

  /** Counts a pre-warm launch. */
  override async launchMatch(_mods?: ModIdentity[]): Promise<Result<void, Error>> {
    this.launchMatchCount += 1;
    return Result.ok(undefined);
  }

  /** Counts a session kill. */
  override async killGame(): Promise<Result<void, Error>> {
    this.killGameCount += 1;
    return Result.ok(undefined);
  }

  /** Counts a return to the map window. */
  async showMainWindow(): Promise<Result<void, Error>> {
    this.showMainCount += 1;
    return Result.ok(undefined);
  }
}

/** Strips a password if a command error echoed it. */
function redactPassword(message: string, password: string): string {
  if (!password) return message;
  return message.split(password).join("[redacted]");
}

/** Normalizes an invoke rejection into text. */
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Kyber join failed";
}
