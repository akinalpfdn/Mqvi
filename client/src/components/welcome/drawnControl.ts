/** What a visitor would expect to answer a click. */
const CONTROLS = "button, input, textarea, label, .panel-tab, .user-avatar-btn, .ub-user, .inbox-row, .ch-tree-voice-user, .invite-card-copy";

/** The control of the drawn apps under a point of the window.
 *  The apps are inert, and an inert part is not there for the pointer. It is let in for the length of the question. */
export function drawnControlAt(stage: HTMLElement, x: number, y: number): Element | null {
  const inert = stage.querySelectorAll("[inert]");
  inert.forEach((node) => node.removeAttribute("inert"));
  const hit = document.elementFromPoint(x, y);
  inert.forEach((node) => node.setAttribute("inert", ""));
  const control = hit?.closest(CONTROLS);
  // `data-real` marks what works by itself.
  return control?.closest(".welcome-app, .welcome-phone") && !control.closest("[data-real]") ? control : null;
}
