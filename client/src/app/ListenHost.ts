// Marks this desktop process as the local listen-server host.
/** This process hosts battles inside its own Battlefront. Joiners are not marked. */
export class ListenHost {
  private static _instance: ListenHost | undefined;
  private active = false;

  private constructor() {}

  /** Shared flag for the window that spawned the master. */
  static get instance(): ListenHost {
    ListenHost._instance ??= new ListenHost();
    return ListenHost._instance;
  }

  /** The next battles start in this machine's game. */
  mark(): void {
    this.active = true;
  }

  /** A join, or a failed host start, is not a listen host. */
  clear(): void {
    this.active = false;
  }

  /** True when this client must not call JoinServer. */
  isActive(): boolean {
    return this.active;
  }
}
