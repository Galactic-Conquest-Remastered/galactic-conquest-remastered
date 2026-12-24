// This build's release and wire protocol, and what a player is told when the host's app speaks another one.
import { version } from "../../package.json";

/** This app's release number, shown to players. */
export const APP_RELEASE: string = version;

/** The wire protocol this client speaks; gc-protocol's PROTOCOL_VERSION must match it. */
export const PROTOCOL_VERSION = 3;

/** Which end of a refused join has to update. */
export type Outdated = "client" | "host";

/** The refusal shown for each; `detail` is also the error a refused join or socket carries. */
export const OUTDATED: Record<Outdated, { title: string; detail: string }> = {
  client: {
    title: "Your app is out of date",
    detail: `You have Galactic Conquest ${APP_RELEASE}, which is older than the host's. Update it to join this campaign.`,
  },
  host: {
    title: "The host is out of date",
    detail: `The host runs an older Galactic Conquest than your ${APP_RELEASE}. You can join once the host updates.`,
  },
};

/** The query a join and a campaign socket report this build with; a host from before the check ignores it. */
export function versionQuery(): string {
  return `protocol=${PROTOCOL_VERSION}&release=${encodeURIComponent(APP_RELEASE)}`;
}

/** Which end is behind when the server speaks `serverProtocol` and it differs from ours. */
export function outdatedEnd(serverProtocol: number): Outdated {
  return serverProtocol > PROTOCOL_VERSION ? "client" : "host";
}

/** The end a refused join's error code names, or null for any other refusal. */
export function outdatedFromCode(code: string): Outdated | null {
  return code === "client_outdated" ? "client" : code === "host_outdated" ? "host" : null;
}

/** The end an error message names, or null when it is not a version refusal. */
export function outdatedFromError(error: string): Outdated | null {
  return error === OUTDATED.client.detail ? "client" : error === OUTDATED.host.detail ? "host" : null;
}
