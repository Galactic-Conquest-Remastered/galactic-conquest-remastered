// Tauri command that opens the loopback TLS pin proxy.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth";
import { TlsProxyPort, type ProxyTarget } from "../net/CampaignTransport.js";

/** Desktop proxy. The webview then uses the returned loopback origin. */
export class TauriTlsProxyPort extends TlsProxyPort {
  private static _instance: TauriTlsProxyPort | undefined;

  private constructor() {
    super();
  }

  /** Shared Tauri proxy port. */
  static get instance(): TauriTlsProxyPort {
    TauriTlsProxyPort._instance ??= new TauriTlsProxyPort();
    return TauriTlsProxyPort._instance;
  }

  /** True inside the desktop shell. */
  static available(): boolean {
    return isTauri();
  }

  /** Asks the shell to pin this host, reachable at any of `targets`, and returns the loopback origin. */
  async open(target: {
    targets: readonly ProxyTarget[];
    fingerprint: string;
  }): Promise<Result<string, string>> {
    if (!isTauri()) {
      return Result.err("Certificate pinning requires the desktop app.");
    }
    try {
      const origin = await invoke<string>("open_pinned_proxy", {
        targets: target.targets,
        fingerprint: target.fingerprint,
      });
      return Result.ok(origin);
    } catch (error) {
      const message = typeof error === "string" ? error : "Could not open the TLS proxy.";
      return Result.err(message);
    }
  }

  /** Asks the shell to reach the host over EOS, pin its certificate, and return the loopback origin. */
  async openEos(target: { peer: string; fingerprint: string }): Promise<Result<string, string>> {
    if (!isTauri()) {
      return Result.err("EOS join codes require the desktop app.");
    }
    try {
      const origin = await invoke<string>("open_eos_proxy", {
        peer: target.peer,
        fingerprint: target.fingerprint,
      });
      return Result.ok(origin);
    } catch (error) {
      const message = typeof error === "string" ? error : "Could not reach the host over EOS.";
      return Result.err(message);
    }
  }
}
