// BF2 card hover: full amber ring plus a thick top-left L that grows in.
import "./cardHover.css";

// Overlay drawn inside a hoverable card. Visibility is CSS on the parent.
export function CardHover() {
  return (
    <span className="card-hover" aria-hidden="true">
      <span className="card-hover-ring" />
      <span className="card-hover-top" />
      <span className="card-hover-side" />
    </span>
  );
}
