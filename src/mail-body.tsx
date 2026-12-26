import DOMPurify from "dompurify";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Mail } from "./data";

function prepareMail(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const body = DOMPurify.sanitize(template.content, {
    USE_PROFILES: { html: true },
    ALLOW_DATA_ATTR: false,
    FORBID_ATTR: ["autofocus", "contenteditable"],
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
    ],
    RETURN_DOM: true,
  });
  if (!body?.innerHTML.trim()) return null;
  for (const link of body.querySelectorAll("a[href]")) {
    const original = link.getAttribute("href")!;
    link.removeAttribute("href");
    link.removeAttribute("target");
    if (/^https?:\/\//i.test(original)) {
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
  return { content: body.innerHTML, hasRemoteImages };
}

function isolatedDocument(content: string, showImages: boolean) {
  const imageSources = showImages ? "data: https: http:" : "data:";
  return `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imageSources}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <meta name="referrer" content="no-referrer">
    <style>
      html { overflow-wrap: anywhere; }
      body { margin: 0; display: flow-root; background: #fff; color: #202124; font: 14px/1.5 Arial, sans-serif; }
      img { max-width: 100%; }
    </style></head><body>${content}</body></html>`;
}

export function MailBody({
  message,
  trustedSenders,
  trustSender,
  onError,
}: {
  message: Mail;
  trustedSenders: string[];
  trustSender: (address: string) => void;
  onError: (reason: unknown) => void;
}) {
  const [showOnce, setShowOnce] = useState(false);
  const mail = useMemo(
    () => (message.html?.trim() ? prepareMail(message.html) : null),
    [message.html],
  );
  const sender = message.address.trim().toLowerCase();
  const hasSender = /^[^\s@]+@[^\s@]+$/.test(sender);
  const trusted = hasSender && trustedSenders.includes(sender);
  const showImages = Boolean(mail?.hasRemoteImages && (trusted || showOnce));
  const dispose = useRef(() => {});
  useEffect(() => () => dispose.current(), []);
  if (!mail) {
    return (
      <div className="letter-body">
        {message.body || "This message has no text body."}
      </div>
    );
  }
  return (
    <>
      {mail.hasRemoteImages && !trusted && (!showOnce || hasSender) && (
        <div className="mail-image-controls">
          <span>
            {showOnce
              ? "Remote images allowed for this email."
              : "Remote images blocked."}
          </span>
          {!showOnce && (
            <button className="quiet" onClick={() => setShowOnce(true)}>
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
        className="letter-html"
        title="Formatted email"
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        srcDoc={isolatedDocument(mail.content, showImages)}
        onLoad={(event) => {
          dispose.current();
          const frame = event.currentTarget;
          const content = frame.contentDocument;
          if (!content?.body) return;
          const resize = () => {
            frame.style.height = `${Math.ceil(Math.max(content.body.scrollHeight, content.body.getBoundingClientRect().height)) + 2}px`;
          };
          const observer = new ResizeObserver(resize);
          observer.observe(content.body);
          resize();
          const followLink = (event: MouseEvent) => {
            const link = (event.target as Element | null)?.closest?.("a");
            if (!link) return;
            event.preventDefault();
            const url = link.getAttribute("data-mail-url");
            if (!url || event.type !== "click" || !event.isTrusted) return;
            if (window.desktop) {
              void window.desktop.openMailLink(url).catch(onError);
            } else {
              window.open(url, "_blank", "noopener,noreferrer");
            }
          };
          const forwardShortcut = (event: KeyboardEvent) => {
            if (event.key === "Enter" || !event.isTrusted) return;
            if (!window.dispatchEvent(new KeyboardEvent("keydown", event))) {
              event.preventDefault();
            }
          };
          content.addEventListener("click", followLink);
          content.addEventListener("auxclick", followLink);
          content.addEventListener("keydown", forwardShortcut);
          dispose.current = () => {
            observer.disconnect();
            content.removeEventListener("click", followLink);
            content.removeEventListener("auxclick", followLink);
            content.removeEventListener("keydown", forwardShortcut);
          };
        }}
      />
    </>
  );
}
