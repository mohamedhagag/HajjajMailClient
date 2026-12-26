import DOMPurify from "dompurify";
import { Image } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Draft, Mail } from "./data";
import darkReaderScript from "./mail-dark-reader.ts?worker&url";

export type MessageContentMenu = {
  x: number;
  y: number;
  anchor: HTMLElement;
  selection: string;
  link?: { url: string; open: () => void };
  reloadDisplay: () => void;
};

export function draftFromMailto(address: string): Pick<Draft, "to" | "cc" | "bcc" | "subject" | "body"> {
  const url = new URL(address);
  if (url.protocol !== "mailto:" || url.host) throw new Error("Invalid email link.");
  // A plus sign in a mailto URI is literal, including in address tags.
  const query = new URLSearchParams(url.search.replaceAll("+", "%2B"));
  const headers = new URLSearchParams(
    Array.from(query, ([field, value]) => [field.toLowerCase(), value]),
  );
  const recipients = (values: string[]) => {
    if (values.some((value) => /[\x00-\x1f\x7f]/.test(value)))
      throw new Error("Invalid recipient in email link.");
    return values.map((value) => value.trim()).filter(Boolean).join(", ");
  };
  return {
    to: recipients([decodeURIComponent(url.pathname), ...headers.getAll("to")]),
    cc: recipients(headers.getAll("cc")),
    bcc: recipients(headers.getAll("bcc")),
    subject: (headers.get("subject") || "").replace(/[\x00-\x1f\x7f]+/g, " "),
    body: (headers.get("body") || "").replace(/\r\n?/g, "\n"),
  };
}

function prepareMail(html: string, inlineImages?: Mail["inlineImages"]) {
  const template = document.createElement("template");
  template.innerHTML = html;
  if (inlineImages) {
    for (const image of template.content.querySelectorAll("img[src]")) {
      const source = image.getAttribute("src")?.trim() || "";
      if (!/^cid:/i.test(source)) continue;
      let id = source.slice(4);
      try {
        id = decodeURIComponent(id);
      } catch {
        // Some senders include literal percent characters in a Content-ID.
      }
      id = id.replace(/^<|>$/g, "");
      const data = Object.hasOwn(inlineImages, id) ? inlineImages[id] : "";
      if (data) image.setAttribute("src", data);
    }
  }
  const body = DOMPurify.sanitize(template.content, {
    USE_PROFILES: { html: true },
    ALLOW_DATA_ATTR: false,
    FORBID_ATTR: ["autofocus", "contenteditable", "nonce"],
    FORBID_TAGS: [
      "base",
      "form",
      "input",
      "button",
      "iframe",
      "link",
      "meta",
      "object",
      "embed",
      "script",
    ],
    RETURN_DOM: true,
  });
  if (!body?.innerHTML.trim()) return null;
  for (const link of body.querySelectorAll("a[href]")) {
    const original = link.getAttribute("href")!.trim();
    link.removeAttribute("href");
    link.removeAttribute("target");
    if (/^(?:https?:\/\/|mailto:|tel:|sms:)/i.test(original)) {
      link.setAttribute("data-mail-url", original);
      link.setAttribute("href", "#");
    }
  }
  let hasRemoteImages = false;
  for (const element of body.querySelectorAll(
    "img[src], [srcset], [background]",
  )) {
    for (const attribute of ["src", "srcset", "background"]) {
      const value = element.getAttribute(attribute);
      if (!value) continue;
      const remote =
        attribute === "srcset"
          ? /(^|,\s*)(?:https?:)?\/\//i.test(value.trim())
          : /^(?:https?:)?\/\//i.test(value.trim());
      if (remote) hasRemoteImages = true;
      element.setAttribute(
        attribute,
        attribute === "srcset"
          ? value.trim().replace(/(^|,\s*)\/\//g, "$1https://")
          : value.trim().replace(/^\/\//, "https://"),
      );
    }
  }
  const remoteStyleImage = /url\(\s*["']?(?:https?:)?\/\//i;
  hasRemoteImages ||= Array.from(body.querySelectorAll("[style], style")).some(
    (element) =>
      remoteStyleImage.test(
        element.getAttribute("style") ?? element.textContent ?? "",
      ),
  );
  const styleElements = Array.from(body.querySelectorAll("style"));
  const styles = styleElements.map((element) => element.outerHTML).join("");
  for (const element of styleElements) element.remove();
  return { content: body.innerHTML, styles, hasRemoteImages };
}

function isolatedDocument(
  content: string,
  styles: string,
  showImages: boolean,
  darkNonce: string,
) {
  const imageSources = showImages ? "data: https: http:" : "data:";
  const scriptPolicy = darkNonce ? `; script-src 'nonce-${darkNonce}'` : "";
  const textColor = darkNonce ? "#e8e6e3" : "#202124";
  return `<!doctype html><html${darkNonce ? " data-mail-dark" : ""}><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imageSources}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'${scriptPolicy}">
    <meta name="referrer" content="no-referrer">
    <style>
      html { overflow-wrap: anywhere; }
      body { margin: 0; display: flow-root; color: ${textColor}; font: 14px/1.5 Arial, sans-serif; }
      img { max-width: 100%; }
      table { max-width: 100%; }
    </style>${styles}<style>
      html:root, body[data-mail-frame] {
        height: auto !important;
        min-height: 0 !important;
        max-height: none !important;
        position: static !important;
      }
      html:root { overflow-y: hidden !important; }
      body[data-mail-frame] { display: flow-root !important; overflow: visible !important; }
    </style></head><body data-mail-frame>${content}</body></html>`;
}

export function MailBody({
  dark,
  message,
  loadRemoteImages,
  trustedSenders,
  trustSender,
  onCompose,
  onError,
  onMessageMenu,
}: {
  dark: boolean;
  message: Mail;
  loadRemoteImages: boolean;
  trustedSenders: string[];
  trustSender: (address: string) => void;
  onCompose: (fields: ReturnType<typeof draftFromMailto>) => void;
  onError: (reason: unknown) => void;
  onMessageMenu: (menu: MessageContentMenu) => void;
}) {
  const [showOnce, setShowOnce] = useState(false);
  const [revision, setRevision] = useState(0);
  const reloadDisplay = () => setRevision((value) => value + 1);
  const mail = useMemo(
    () => (message.html?.trim() ? prepareMail(message.html, message.inlineImages) : null),
    [message.html, message.inlineImages],
  );
  const sender = message.address.trim().toLowerCase();
  const hasSender = /^[^\s@]+@[^\s@]+$/.test(sender);
  const trusted = hasSender && trustedSenders.includes(sender);
  const showImages = Boolean(
    mail?.hasRemoteImages && (loadRemoteImages || trusted || showOnce),
  );
  const darkNonce = useMemo(
    () => (dark ? crypto.randomUUID() : ""),
    [dark, mail, showImages],
  );
  const frameRef = useRef<HTMLIFrameElement>(null);
  const handlers = useRef({ onMessageMenu, onError, onCompose });
  useLayoutEffect(() => {
    handlers.current = { onMessageMenu, onError, onCompose };
  }, [onMessageMenu, onError, onCompose]);
  const source = mail
    ? isolatedDocument(mail.content, mail.styles, showImages, darkNonce)
    : "";
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || !source) return;
    let detach = () => {};
    let previous: Document | null = null;
    const attach = () => {
      const content = frame.contentDocument;
      const body = content?.body;
      if (
        !content ||
        !body?.hasAttribute("data-mail-frame") ||
        previous === content
      )
        return;
      detach();
      previous = content;
      let measureId = 0;
      const measure = () => {
        measureId = 0;
        if (
          frame.contentDocument !== content ||
          !frame.getBoundingClientRect().width
        )
          return;
        const bounds = body.getBoundingClientRect();
        const height =
          Math.ceil(Math.max(bounds.bottom, bounds.top + body.scrollHeight)) +
          2;
        if (height > 2 && frame.style.height !== `${height}px`) {
          frame.style.height = `${height}px`;
        }
      };
      const update = () => {
        if (!measureId) measureId = window.requestAnimationFrame(measure);
      };
      const observer = new ResizeObserver(update);
      observer.observe(body);
      if (frame.parentElement) observer.observe(frame.parentElement);
      const openLink = (url: string) => {
        if (/^mailto:/i.test(url)) {
          try {
            handlers.current.onCompose(draftFromMailto(url));
          } catch (reason) {
            handlers.current.onError(reason);
          }
        } else if (window.desktop) {
          void window.desktop.openMailLink(url).catch(handlers.current.onError);
        } else {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      };
      const followLink = (event: MouseEvent) => {
        const link = (event.target as Element | null)?.closest?.("a");
        if (!link) return;
        event.preventDefault();
        const url = link.getAttribute("data-mail-url");
        if (url && event.type === "click" && event.isTrusted) openLink(url);
      };
      const forwardShortcut = (event: KeyboardEvent) => {
        if (event.key === "Enter" || !event.isTrusted) return;
        if (!window.dispatchEvent(new KeyboardEvent("keydown", event)))
          event.preventDefault();
      };
      const openMessageMenu = (event: MouseEvent) => {
        if (!event.isTrusted) return;
        event.preventDefault();
        const bounds = frame.getBoundingClientRect();
        const url = (event.target as Element | null)
          ?.closest?.("a[href]")
          ?.getAttribute("data-mail-url");
        handlers.current.onMessageMenu({
          x: bounds.left + event.clientX,
          y: bounds.top + event.clientY,
          anchor: frame,
          selection: content.getSelection()?.toString() || "",
          link: url ? { url, open: () => openLink(url) } : undefined,
          reloadDisplay,
        });
      };
      content.addEventListener("click", followLink);
      content.addEventListener("auxclick", followLink);
      content.addEventListener("contextmenu", openMessageMenu);
      content.addEventListener("keydown", forwardShortcut);
      content.addEventListener("load", update, true);
      content.addEventListener("error", update, true);
      window.addEventListener("focus", update);
      document.addEventListener("visibilitychange", update);
      measure();
      update();
      if (darkNonce && content.documentElement.hasAttribute("data-mail-dark")) {
        // Run only the bundled library under this mail document's CSP nonce.
        const script = content.createElement("script");
        script.nonce = darkNonce;
        script.type = "module";
        script.src = new URL(darkReaderScript, window.location.href).href;
        script.addEventListener("load", () => script.remove(), { once: true });
        content.head.append(script);
      }
      detach = () => {
        window.cancelAnimationFrame(measureId);
        observer.disconnect();
        content.removeEventListener("click", followLink);
        content.removeEventListener("auxclick", followLink);
        content.removeEventListener("contextmenu", openMessageMenu);
        content.removeEventListener("keydown", forwardShortcut);
        content.removeEventListener("load", update, true);
        content.removeEventListener("error", update, true);
        window.removeEventListener("focus", update);
        document.removeEventListener("visibilitychange", update);
      };
    };
    frame.addEventListener("load", attach);
    attach();
    return () => {
      frame.removeEventListener("load", attach);
      detach();
    };
  }, [source, darkNonce, revision]);
  if (!mail) {
    return (
      <div
        className="letter-body"
        tabIndex={-1}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onMessageMenu({
            x: event.clientX,
            y: event.clientY,
            anchor: event.currentTarget,
            selection: window.getSelection()?.toString() || "",
            reloadDisplay,
          });
        }}
      >
        {message.body || "This message has no text body."}
      </div>
    );
  }
  return (
    <>
      {mail.hasRemoteImages &&
        !loadRemoteImages &&
        !trusted &&
        (!showOnce || hasSender) && (
        <div className="mail-image-controls">
          <span>
            {showOnce
              ? "Remote images allowed for this email."
              : "Remote images blocked."}
          </span>
          {!showOnce && (
            <button
              className="primary"
              type="button"
              onClick={() => setShowOnce(true)}
            >
              <Image size={17} aria-hidden="true" />
              Show images
            </button>
          )}
          {hasSender && (
            <button
              className="quiet"
              title={`Always show images from ${message.address}`}
              onClick={() => trustSender(sender)}
            >
              Always show from this sender
            </button>
          )}
        </div>
      )}
      <iframe
        key={revision}
        ref={frameRef}
        className="letter-html"
        title="Formatted email"
        sandbox={dark ? "allow-same-origin allow-scripts" : "allow-same-origin"}
        referrerPolicy="no-referrer"
        srcDoc={source}
      />
    </>
  );
}
