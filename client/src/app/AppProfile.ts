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

  /** The display name override exactly as given; else `name`, tagged ` [instance]` in a test instance. */
  async labelName(name: string): Promise<string> {
    const view = await this.load();
    if (view.displayName) return view.displayName;
    return view.instance ? `${name} [${view.instance}]` : name;
  }

  // Calls the shell once; the normal app is assumed when the call fails.
  private load(): Promise<ProfileView> {
    this.view ??= invoke<ProfileView>("app_profile").catch(() => ({ instance: null, gameEnabled: true }));
    return this.view;
  }
}
