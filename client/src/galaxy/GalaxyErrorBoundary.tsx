// Stops a galaxy render error from unmounting the lobby underneath.
import { Component, type ReactNode } from "react";

type GalaxyErrorBoundaryProps = {
  children: ReactNode;
};

type GalaxyErrorBoundaryState = {
  message: string | null;
};

/** Catches a map render failure and leaves the rest of the shell mounted. */
export class GalaxyErrorBoundary extends Component<
  GalaxyErrorBoundaryProps,
  GalaxyErrorBoundaryState
> {
  state: GalaxyErrorBoundaryState = { message: null };

  // Shows the render error instead of blanking the window.
  static getDerivedStateFromError(error: unknown): GalaxyErrorBoundaryState {
    const message = error instanceof Error ? error.message : "The galaxy failed to open.";
    return { message };
  }

  render() {
    if (this.state.message) {
      return <div className="gx-app-msg">{this.state.message}</div>;
    }
    return this.props.children;
  }
}
