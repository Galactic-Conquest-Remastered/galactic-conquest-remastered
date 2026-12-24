// Join UX helper: checks the campaign server answers before joining.
import { ConquestApi } from "../net/ConquestApi.js";

/** Checks a campaign server before joining. */
export class JoinProbe {
  private static _instance: JoinProbe | undefined;

  private constructor() {}

  /** Shared join probe helper. */
  static get instance(): JoinProbe {
    JoinProbe._instance ??= new JoinProbe();
    return JoinProbe._instance;
  }

  /** True for a host from before the version check: it reports no protocol and would seat this app anyway. */
  async predatesVersionCheck(api: ConquestApi, matchID: string): Promise<boolean> {
    const info = await api.info(matchID);
    return info.isOk && info.value.protocol === undefined;
  }

  /** Confirms the server is reachable before join. */
  async isReachable(origin: string): Promise<boolean> {
    return ConquestApi.forOrigin(origin).health();
  }
}
