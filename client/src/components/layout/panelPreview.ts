import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useRoleStore } from "../../stores/roleStore";
import type { Tab } from "../../stores/uiStore";
import { mentionsToText } from "../../utils/mentions";
import { reducedMotion } from "./useNavigationMotion";
import "./PanelDrag.css";

// Inactive views are unmounted. Preview only already available text, never
// mount a second conversation, fetch attachments or acknowledge unread messages.
function backgroundCard(tab: Tab, button: HTMLElement) {
  const card = document.createElement("div");
  card.className = "panel-preview-card";
  card.setAttribute("aria-hidden", "true");
  const heading = document.createElement("strong");
  const icon = button.querySelector(".tab-icon");
  if (icon) heading.append(icon.cloneNode(true));
  heading.append(tab.label);
  card.append(heading);
  const blocks = useBlockStore.getState();
  const me = useAuthStore.getState().user?.id;
  if (me && blocks.hasLoaded && (tab.type === "dm" || tab.type === "text")) {
    const dm = useDMStore.getState();
    const channel = dm.channels.find((item) => item.id === tab.channelId);
    const messages = tab.type === "text" ? useMessageStore.getState().messagesByChannel[tab.channelId]
      : channel?.status === "accepted" && !channel.other_user.deleted_at && !blocks.isBlocked(channel.other_user.id)
        ? dm.messagesByChannel[tab.channelId] : undefined;
    const server = tab.serverInfo?.serverId ?? "";
    const members = tab.type === "text" ? useMemberStore.getState().membersByServer[server] ?? [] : channel ? [channel.other_user] : [];
    const roles = useRoleStore.getState().rolesByServer[server] ?? [];
    for (const message of messages?.slice(-4) ?? []) {
      if (!message.content || blocks.isBlocked(message.user_id) || message.content.includes("||")) continue;
      const bubble = document.createElement("span");
      bubble.dir = "auto";
      bubble.dataset.side = message.user_id === me ? "out" : "in";
      // Names first: a cut could split a token.
      bubble.textContent = mentionsToText(message.content, members, roles).slice(0, 100);
      card.append(bubble);
    }
  }
  document.body.append(card);
  return card;
}

const landings = new WeakMap<HTMLElement, Animation>();

// Animate from the pointer to the final, measured pane. A source disappearing
// on merge can change the entire layout, so a predicted half-rect is unreliable.
export function settlePanel(surface: HTMLElement, from: DOMRect) {
  landings.get(surface)?.cancel();
  if (reducedMotion() || !surface.animate) return;
  const to = surface.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return;
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  surface.classList.add("panel-settling");
  const motion = surface.animate([
    { transform: `translate3d(${dx}px,${dy}px,0) scale(${from.width / to.width},${from.height / to.height})`,
      easing: "cubic-bezier(.2,.72,.22,1)" },
    { transform: "translate3d(-.5%,-.5%,0) scale(1.01)", offset: .68, easing: "ease-in-out" },
    { transform: "translate3d(.15%,.15%,0) scale(.997)", offset: .86, easing: "ease-out" },
    { transform: "none" },
  ], 380);
  landings.set(surface, motion);
  motion.oncancel = motion.onfinish = () => {
    if (landings.get(surface) !== motion) return;
    landings.delete(surface);
    surface.classList.remove("panel-settling");
  };
}

export function liftPanel(surface: HTMLElement, button: HTMLElement, tab: Tab, active: boolean, x: number, y: number) {
  landings.get(surface)?.cancel();
  const origin = (active ? surface : button).getBoundingClientRect();
  const node = active ? surface : backgroundCard(tab, button);
  const { width, height } = active ? origin : node.getBoundingClientRect();
  const scale = Math.min(1, 280 / Math.max(1, width), 180 / Math.max(1, height));
  const reduce = reducedMotion();
  const left = (clientX: number) => clientX - width * scale / 2;
  const top = (clientY: number) => clientY - Math.min(24, height * scale / 2);
  node.style.width = width + "px";
  node.style.height = height + "px";
  node.style.transform = `scale(${scale})`;
  node.style.borderRadius = 18 / scale + "px";
  node.classList.add("panel-lifted");
  button.classList.add("panel-drag-source");
  document.body.classList.add("panel-dragging");
  let lastX = x;
  let level = 0;
  function move(clientX: number, clientY: number) {
    node.style.translate = left(clientX) + "px " + top(clientY) + "px";
    if (!reduce && lastX !== clientX) {
      node.style.rotate = Math.max(-3, Math.min(3, (clientX - lastX) * .2)) + "deg";
      window.clearTimeout(level);
      level = window.setTimeout(() => node.style.removeProperty("rotate"), 90);
      lastX = clientX;
    }
  }
  move(x, y);
  const lift = !reduce && width && height ? node.animate?.([
    { transform: `translate3d(${origin.left - left(x)}px,${origin.top - top(y)}px,0) scale(${origin.width / width},${origin.height / height})` },
    { transform: `scale(${scale})` },
  ], { duration: 245, easing: "cubic-bezier(.2,.8,.28,1)" }) : undefined;
  function release() {
    const bounds = node.getBoundingClientRect();
    lift?.cancel();
    window.clearTimeout(level);
    document.body.classList.remove("panel-dragging");
    button.classList.remove("panel-drag-source");
    if (active) {
      node.classList.remove("panel-lifted");
      for (const name of ["width", "height", "transform", "translate", "rotate", "border-radius"]) {
        node.style.removeProperty(name);
      }
    } else node.remove();
    return bounds;
  }
  return { move, release };
}
