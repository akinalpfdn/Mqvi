import type { Target } from "./chatsContext";
import { isScene } from "./scenes";

/** What a visitor would press. */
const CONTROLS = "button, .input-box, .inbox-row, .panel-tab";
/** What only somebody with an account can do: write, call, and bring people together. */
const ACCOUNT = ".input-box, .sidebar-add-action, .ch-tree-add-server, .inbox-requests, .phone-home .panel-tab-nav-btn, #spot-friends, [data-spot='phone-friends']";

/** What a press on the drawn apps does at a point of the window: it opens something, or it takes an account. */
export function drawnActionAt(stage: HTMLElement, x: number, y: number): Target | "account" | null {
  // The apps are inert, and an inert part is not there for the pointer. It is let in for the length of the question.
  const inert = stage.querySelectorAll("[inert]");
  inert.forEach((node) => node.removeAttribute("inert"));
  const hit = document.elementFromPoint(x, y);
  inert.forEach((node) => node.setAttribute("inert", ""));
  // `data-real` marks what works by itself.
  if (!hit?.closest(".welcome-app, .welcome-phone") || hit.closest("[data-real]")) return null;
  if (hit.closest(".sb-header-brand")) return "start";
  const target = hit.closest<HTMLElement>("[data-go]")?.dataset.go;
  if (target) return target as Target;
  const control = hit.closest<HTMLElement>(CONTROLS);
  if (!control) return null;
  if (control.closest(ACCOUNT) || control.querySelector(".dm-call-icon")) return "account";
  const spot = control.dataset.spot ?? control.id.replace("spot-", "");
  return isScene(spot) ? spot : null;
}
