// How players reach a hosted campaign: Epic's relays (no IP shared) or the host's own address.

/** The campaign's connection choice; EOS relay is the default. */
export type HostNetwork =
  | {
      mode: "eos";
      /** Listed in the public lobby browser; off by default. */
      public?: boolean;
    }
  | {
      mode: "direct";
      /** Port players connect to; the join code holds the addresses found on this PC. */
      port: number;
    };

/** Port offered when the host first switches to Direct. */
export const DEFAULT_DIRECT_PORT = 7650;

/** The connection a new campaign starts with. */
export const DEFAULT_HOST_NETWORK: HostNetwork = { mode: "eos" };

/** Why a direct port cannot be used, or null when it can. */
export function directNetworkProblem(network: HostNetwork): string | null {
  if (network.mode !== "direct") return null;
  if (!Number.isInteger(network.port) || network.port < 1024 || network.port > 65535) {
    return "Port must be between 1024 and 65535.";
  }
  return null;
}

/** Reads a saved connection, falling back to the default for old saves; a saved direct address is dropped. */
export function parseHostNetwork(value: unknown): HostNetwork {
  if (typeof value !== "object" || value === null) return DEFAULT_HOST_NETWORK;
  const record = value as Record<string, unknown>;
  if (record.mode === "direct" && typeof record.port === "number") {
    return { mode: "direct", port: record.port };
  }
  return record.public === true ? { mode: "eos", public: true } : DEFAULT_HOST_NETWORK;
}
