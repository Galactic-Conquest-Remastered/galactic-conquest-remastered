// Galactic Conquest boot loading screen while Kyber initializes.
import endorMovie from "../assets/menu/boot-background.webm";
import endorPoster from "../assets/menu/boot-background.jpg";
import "../ui/menuMotion.css";
import "./BootScreen.css";

export type BootScreenStatus = "checking" | "signing-in" | "hosting" | "error";

const STATUS_COPY: Record<"checking" | "signing-in" | "hosting", string> = {
  hosting: "Starting your campaign server.",
  checking: "Checking the Kyber CLI.",
  "signing-in": "Signing in to EA and Kyber.",
};

const FLAVOR = "Conquer worlds. Win the galaxy.";

const MARK_WIDTHS = [16, 26, 36, 46, 56, 66];

type BootScreenProps = {
  status: BootScreenStatus;
  errorMessage?: string;
};

// Renders the BF II–style loader with live Kyber status copy.
export function BootScreen({ status, errorMessage }: BootScreenProps) {
  const isError = status === "error";

  return (
    <div className={`boot-frame${isError ? " is-error" : ""}`}>
      <video
        className="boot-movie"
        src={endorMovie}
        poster={endorPoster}
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
      />
      <div className="boot-copy menu-enter-fade">
        <div className="boot-aur">Galactic Conquest</div>
        <h1>Galactic Conquest</h1>
        {!isError && <div className="boot-sub">Remastered</div>}
        {isError ? (
          <p className="boot-body boot-body--error">{errorMessage}</p>
        ) : (
          <>
            <p className="boot-status">{STATUS_COPY[status]}</p>
            <p className="boot-body">{FLAVOR}</p>
          </>
        )}
      </div>
      <div className="boot-mark" aria-hidden="true">
        {MARK_WIDTHS.map((width) => (
          <i key={width} style={{ width }} />
        ))}
      </div>
    </div>
  );
}
