import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { drawnControlAt } from "./drawnControl";

/** The answer to a click on the drawn apps: they are a demo, and the real one is a sign-up away. */
export default function DemoNotice({ stage }: { stage: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation("welcome");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    let request = 0;
    const click = (event: MouseEvent) => {
      // The story clicks inside the inert app itself. A visitor's click never gets there.
      if (dialog.current?.open || (event.target as Element).closest("[inert]")) return;
      if (!drawnControlAt(node, event.clientX, event.clientY)) return;
      dialog.current?.showModal();
      // Otherwise the browser rings the first button, as if the visitor had come with the keyboard.
      dialog.current?.focus();
    };
    const point = ({ pointerType, clientX, clientY }: PointerEvent) => {
      if (request || pointerType !== "mouse") return;
      request = requestAnimationFrame(() => {
        request = 0;
        node.toggleAttribute("data-pointing", !!drawnControlAt(node, clientX, clientY));
      });
    };
    node.addEventListener("click", click);
    node.addEventListener("pointermove", point, { passive: true });
    return () => {
      cancelAnimationFrame(request);
      node.removeEventListener("click", click);
      node.removeEventListener("pointermove", point);
    };
  }, [stage]);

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
