import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { desktop } from "./data";

export function ComposerWindow({
  windowRef,
  close,
  busy,
  children,
}: {
  windowRef: RefObject<Window | null>;
  close: () => void;
  busy: boolean;
  children: (detached: boolean) => ReactNode;
}) {
  const canDetach = !!desktop && window.location.protocol === "file:";
  const [target, setTarget] = useState<HTMLElement | null | undefined>(
    canDetach ? undefined : null,
  );
  const handlers = useRef({ close, busy });
  useLayoutEffect(() => {
    handlers.current = { close, busy };
  }, [close, busy]);

  useLayoutEffect(() => {
    if (!canDetach) return;
    const child = window.open("about:blank", "hajjaj-compose");
    if (!child) {
      setTarget(null);
      return;
    }
    windowRef.current = child;
    const childDocument = child.document;
    childDocument.title = "New message — Hajjaj Mail";
    childDocument.documentElement.lang = document.documentElement.lang || "en";
    childDocument.body.classList.add("detached-compose");
    for (const style of document.head.querySelectorAll<
      HTMLLinkElement | HTMLStyleElement
    >('link[rel="stylesheet"], style')) {
      const copy = childDocument.importNode(style, true);
      if (style instanceof HTMLLinkElement)
        (copy as HTMLLinkElement).href = style.href;
      childDocument.head.append(copy);
    }
    const themeAttributes = [
      "data-theme",
      "data-look",
      "data-custom-accent",
      "data-custom-background",
      "style",
    ];
    const syncTheme = () => {
      for (const attribute of themeAttributes) {
        const value = document.documentElement.getAttribute(attribute);
        if (value === null)
          childDocument.documentElement.removeAttribute(attribute);
        else childDocument.documentElement.setAttribute(attribute, value);
      }
    };
    syncTheme();
    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: themeAttributes,
    });
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        handlers.current.close();
      }
    };
    const beforeClose = (event: BeforeUnloadEvent) => {
      if (handlers.current.busy) {
        event.preventDefault();
        event.returnValue = false;
        return;
      }
      handlers.current.close();
    };
    const saveWhenAppCloses = () => handlers.current.close();
    child.addEventListener("keydown", keydown);
    child.addEventListener("beforeunload", beforeClose);
    window.addEventListener("beforeunload", saveWhenAppCloses);
    setTarget(childDocument.body);
    child.focus();
    return () => {
      themeObserver.disconnect();
      window.removeEventListener("beforeunload", saveWhenAppCloses);
      child.removeEventListener("keydown", keydown);
      child.removeEventListener("beforeunload", beforeClose);
      if (!child.closed) child.close();
      windowRef.current = null;
    };
  }, [canDetach, windowRef]);

  if (target === undefined) return null;
  return target ? createPortal(children(true), target) : children(false);
}
