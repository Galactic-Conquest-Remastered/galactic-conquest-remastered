// Holds the locally selected ship id for the map HUD.

/** Holds the selected fleet id across map clicks and HUD updates. */
class ShipOrderStore {
  private selectedFleetId: string | null = null;
  private readonly listeners = new Set<() => void>();

  /** Subscribes to selection changes. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Currently selected ship id, or null. */
  getSnapshot = (): string | null => this.selectedFleetId;

  /** Selects one ship, or clears the selection. */
  select(fleetId: string | null): void {
    if (this.selectedFleetId === fleetId) return;
    this.selectedFleetId = fleetId;
    this.emit();
  }

  /** Notifies selection listeners. */
  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const shipOrderStore = new ShipOrderStore();
