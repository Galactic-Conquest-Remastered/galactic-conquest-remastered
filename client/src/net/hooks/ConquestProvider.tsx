// React context supplying the active ConquestSession to net hooks.
import {
  createContext,
  useContext,
  type ReactNode,
} from "react";
import type { ConquestSessionPort } from "../ConquestSessionPort.js";

const ConquestContext = createContext<ConquestSessionPort | null>(null);

export type ConquestProviderProps = {
  session: ConquestSessionPort | null;
  children: ReactNode;
};

/** Provides the live ConquestSession to descendant hooks. */
export function ConquestProvider({ session, children }: ConquestProviderProps) {
  return (
    <ConquestContext.Provider value={session}>
      {children}
    </ConquestContext.Provider>
  );
}

/** Returns the ConquestSession from context (null when disconnected). */
export function useConquestSession(): ConquestSessionPort | null {
  return useContext(ConquestContext);
}
