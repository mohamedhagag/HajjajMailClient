import DOMPurify from "dompurify";
import type { Account, Draft } from "./data";

const signatureTags = [
  "a", "b", "blockquote", "br", "div", "em", "font", "h1", "h2", "h3", "h4",
  "hr", "i", "img", "li", "ol", "p", "s", "small", "span", "strong", "sub", "sup",
  "table", "tbody", "td", "th", "thead", "tr", "u", "ul",
];
const signatureStyles = new Set([
  "background-color", "border-collapse", "border-spacing", "color", "font-family",
  "font-size", "font-style", "font-weight", "height", "letter-spacing", "line-height",
  "max-width", "text-align", "text-decoration", "vertical-align", "width",
  ...["top", "right", "bottom", "left"].flatMap((side) => [
    "padding-" + side, "margin-" + side, "border-" + side + "-color",
    "border-" + side + "-style", "border-" + side + "-width",
  ]),
]);
const textBlocks = new Set(["BLOCKQUOTE", "DIV", "H1", "H2", "H3", "H4", "HR", "LI", "P", "TR"]);
const inlineImage = /^data:(image\/(?:png|gif|jpeg|webp));base64,([a-z0-9+/=]+)$/i;

function signatureText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE)
    return (node.textContent ?? "").replace(/\s+/g, " ");
  if (node instanceof HTMLBRElement) return "\n";
  if (node instanceof HTMLImageElement) return node.alt;
  const text = Array.from(node.childNodes, signatureText).join("");
  if (textBlocks.has(node.nodeName)) return "\n" + text + "\n";
  return node.nodeName === "TD" || node.nodeName === "TH" ? text + " " : text;
}

function signatureTemplate(source: string) {
  const signature = DOMPurify.sanitize(source, {
    ALLOWED_TAGS: signatureTags,
    ALLOWED_ATTR: [
      "align", "alt", "border", "cellpadding", "cellspacing", "color", "colspan",
      "dir", "face", "height", "href", "rowspan", "size", "src", "style", "title",
      "valign", "width",
    ],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  const template = document.createElement("template");
  if (!signature) return template;
  template.content.append(signature);
  for (const element of template.content.querySelectorAll<HTMLElement>("[style]")) {
    const style = document.createElement("span").style;
    for (const property of signatureStyles) {
      const value = element.style.getPropertyValue(property);
      // Negative margins could position the preview over composer controls.
      if (value && !(property.startsWith("margin-") && /[-(]/.test(value))) {
        style.setProperty(property, value);
      }
    }
    if (style.cssText) element.setAttribute("style", style.cssText);
    else element.removeAttribute("style");
  }
  for (const link of template.content.querySelectorAll("a[href]")) {
    if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(link.getAttribute("href")!.trim()))
      link.removeAttribute("href");
  }
  for (const image of template.content.querySelectorAll("img")) {
    const source = image.getAttribute("src")?.trim() ?? "";
    if (!/^https:\/\//i.test(source) && !inlineImage.test(source)) {
      image.replaceWith(document.createTextNode(image.alt));
    }
  }
  return template;
}

export function sanitizeSignatureHtml(source: string) {
  return signatureTemplate(source).innerHTML;
}

export function prepareSignature(account?: Pick<Account, "signature" | "signatureHtml">) {
  const plain = account?.signature?.trim() ?? "";
  const source = account?.signatureHtml?.trim() ?? "";
  if (!source) return { text: plain, html: "", previewHtml: "" };
  const template = signatureTemplate(source);

  const derived = signatureText(template.content)
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  if (!derived && !template.content.querySelector("img"))
    return { text: plain, html: "", previewHtml: "" };

  const html = template.innerHTML;
  for (const link of template.content.querySelectorAll("a[href]")) link.removeAttribute("href");
  return { text: plain || derived, html, previewHtml: template.innerHTML };
}

export const draftSignature = (draft: Draft, accounts: Account[]) =>
  prepareSignature(draft.omitSignature ? undefined :
    accounts.find((account) => account.id === (draft.accountId || accounts[0]?.id)));

export function embedSignatureImages(html: string) {
  const images = new Map<string, NonNullable<Draft["inlineImages"]>[number]>();
  if (!/data:/i.test(html)) return { html, inlineImages: [] };
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const image of template.content.querySelectorAll("img[src]")) {
    const source = image.getAttribute("src")!.trim();
    const match = inlineImage.exec(source);
    if (!match) continue;
    const [, type, data] = match;
    const part = images.get(source) ?? {
      cid: crypto.randomUUID() + "@hajjaj-mail.local",
      type: type.toLowerCase(),
      data,
    };
    images.set(source, part);
    image.setAttribute("src", "cid:" + part.cid);
  }
  return { html: template.innerHTML, inlineImages: [...images.values()] };
}

export function SignaturePreview({ signature }: { signature: ReturnType<typeof prepareSignature> }) {
  return signature.previewHtml
    ? <div className="signature-html" dangerouslySetInnerHTML={{ __html: signature.previewHtml }} />
    : <div className="signature-text">{signature.text}</div>;
}
