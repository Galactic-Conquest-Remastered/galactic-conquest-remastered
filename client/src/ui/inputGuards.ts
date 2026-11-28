// App-wide input guards: Tab never moves focus, and only text inputs allow selection.
import "./noSelect.css";

// True when the event target is a text field where Tab and selection stay native.
export function isTextField(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

// Installs the guards once at startup.
export function installInputGuards(): void {
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab" && !isTextField(event.target)) event.preventDefault();
    },
    true,
  );
  // Blocks drag-selecting and dragging images/links around the UI.
  window.addEventListener("selectstart", (event) => {
    if (!isTextField(event.target)) event.preventDefault();
  });
  window.addEventListener("dragstart", (event) => event.preventDefault());
}
