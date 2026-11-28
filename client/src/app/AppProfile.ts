// Which app profile the shell runs as (normal app or a dev test instance), read once from `app_profile`.
import { invoke } from "@tauri-apps/api/core";

/** Shell `app_profile` reply. */
type ProfileView = { instance: string | null; gameEnabled: boolean; displayName?: string | null };

/** Reads the shell's profile and labels names with the test instance. */
export class AppProfile {
  static readonly instance = new AppProfile();
  private view: Promise<ProfileView> | null = null;

  private constructor() {}

  /** The test instance name, or null for the normal app (and outside the shell). */
  async instanceName(): Promise<string | null> {
    return (await this.load()).instance;
  }

  /** Swaps in the instance's display name override (if any), then appends ` [name]` in a test instance. */
  async labelName(name: string): Promise<string> {
    const view = await this.load();
    const shown = view.displayName ?? name;
    return view.instance ? `${shown} [${view.instance}]` : shown;
  }

  // Calls the shell once; the normal app is assumed when the call fails.
  private load(): Promise<ProfileView> {
    this.view ??= invoke<ProfileView>("app_profile").catch(() => ({ instance: null, gameEnabled: true }));
    return this.view;
  }
}
