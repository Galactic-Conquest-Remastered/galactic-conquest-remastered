// Lets EOS players into the local master: the Tauri shell signs in to Epic and relays their streams.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth";

/** Opens and closes EOS relay hosting for the running master. */
export abstract class EosHostPort {
  /** Accepts EOS streams to the master on `port`; returns this host's EOS id for the join code. */
  abstract open(port: number): Promise<Result<string, string>>;
}

/** The desktop shell's EOS service. */
class TauriEosHostPort extends EosHostPort {
  /** Asks the shell to host over EOS. */
  async open(port: number): Promise<Result<string, string>> {
    try {
      return Result.ok(await invoke<string>("eos_host_open", { port }));
    } catch (error) {
      return Result.err(typeof error === "string" ? error : "Could not start EOS relay hosting.");
    }
  }
}

/** Runtimes without the desktop shell cannot host over EOS. */
class DisabledEosHostPort extends EosHostPort {
  /** Explains how to host without EOS. */
  open(): Promise<Result<string, string>> {
    return Promise.resolve(
      Result.err("EOS relay hosting needs the desktop app. Set Connection to Direct in campaign settings."),
    );
  }
}

/** App-facing EOS hosting, bound to the current runtime. */
export class EosHost {
  private static _port: EosHostPort | undefined;

  /** The port for this runtime. */
  static get instance(): EosHostPort {
    EosHost._port ??= isTauri() ? new TauriEosHostPort() : new DisabledEosHostPort();
    return EosHost._port;
  }

  /** Swaps the port (tests and fakes). */
  static overrideForTests(port: EosHostPort | undefined): void {
    EosHost._port = port;
  }
}
