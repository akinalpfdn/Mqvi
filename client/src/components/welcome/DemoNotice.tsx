import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useChats } from "./chatsContext";
import { drawnActionAt, pressableAt } from "./drawnAction";

/** `picture` is the story's current one. */
type Props = { stage: RefObject<HTMLElement | null>; picture: number };

/** The answer to a click on the drawn apps. What the story tells opens; what takes an account is a sign-up away. */
export default function DemoNotice({ stage, picture }: Props) {
  const { t } = useTranslation("welcome");
  const dialog = useRef<HTMLDialogElement>(null);
  const chats = useChats();
  const go = chats?.go;
  const view = chats?.view;
  /** What the mouse was over when the drawn apps were last asked. */
  const asked = useRef<Element[]>([]);

  // Something else may lie under a resting mouse now.
  useEffect(() => { asked.current = []; }, [picture, view]);

  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    let request = 0;
    const click = (event: MouseEvent) => {
      // The story clicks inside the inert app itself. A visitor's click never gets there.
      if (dialog.current?.open || (event.target as Element).closest("[inert]")) return;
      const action = drawnActionAt(node, event.clientX, event.clientY);
      if (!action) return;
      if (action !== "account") return go?.(action);
      dialog.current?.showModal();
      // Otherwise the browser rings the first button, as if the visitor had come with the keyboard.
      dialog.current?.focus();
    };
    const point = ({ pointerType, clientX, clientY }: PointerEvent) => {
      if (request || pointerType !== "mouse") return;
      request = requestAnimationFrame(() => {
        request = 0;
        const under = pressableAt(node, clientX, clientY);
        const isSame = under.length === asked.current.length && under.every((part, index) => part === asked.current[index]);
        if (under.length && isSame) return;
        asked.current = under;
        node.toggleAttribute("data-pointing", under.length > 0 && !!drawnActionAt(node, clientX, clientY));
      });
    };
    node.addEventListener("click", click);
    node.addEventListener("pointermove", point, { passive: true });
    return () => {
      cancelAnimationFrame(request);
      node.removeEventListener("click", click);
      node.removeEventListener("pointermove", point);
    };
  }, [stage, go]);

  const close = () => dialog.current?.close();
  return (
    <dialog className="welcome-demo" ref={dialog} tabIndex={-1} aria-labelledby="welcome-demo-title"
      onClick={(event) => event.target === event.currentTarget && close()}>
      <div className="welcome-demo-card">
        <img src="/mqvi-icon-128.png" alt="" />
        <h2 id="welcome-demo-title">{t("demo.title")}</h2>
        <p>{t("demo.text")}</p>
        <Link className="welcome-button" to="/register">{t("signUp")}</Link>
        <button type="button" className="welcome-button welcome-button-quiet" onClick={close}>{t("demo.stay")}</button>
      </div>
    </dialog>
  );
}
