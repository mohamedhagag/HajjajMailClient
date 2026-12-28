import type { Draft } from "./data";

const fontSizes = [8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 36, 48];
export const defaultComposerFontSize = 14;

export function composerFontSize(value: unknown, fallback = defaultComposerFontSize) {
  return typeof value === "number" && fontSizes.includes(value) ? value : fallback;
}

export const interfaceFontSizes = [12, 13, 14, 15, 16, 18];
export const defaultInterfaceFontSize = 14;

export function interfaceFontSize(value: unknown) {
  return typeof value === "number" && interfaceFontSizes.includes(value)
    ? value
    : defaultInterfaceFontSize;
}

export function FontSizeSelect({
  id,
  label,
  value,
  onChange,
  sizes = fontSizes,
}: {
  id?: string;
  label: string;
  value: number;
  onChange: (size: number) => void;
  sizes?: number[];
}) {
  return (
    <select
      id={id}
      className="font-size-select"
      title={label}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {sizes.map((size) => (
        <option key={size} value={size}>
          {size} px
        </option>
      ))}
    </select>
  );
}

export function composedHtml(draft: Draft, signature: { text: string; html: string }) {
  const size = composerFontSize(draft.fontSize);
  const content = document.createElement("template");
  if (draft.html) {
    content.innerHTML = draft.html;
    for (const stylesheet of content.content.querySelectorAll(
      'style, link[rel~="stylesheet" i]',
    )) {
      stylesheet.remove();
    }
    for (const element of content.content.querySelectorAll<HTMLElement>(
      "[style], [bgcolor], [background]",
    )) {
      element.removeAttribute("bgcolor");
      element.removeAttribute("background");
      for (const property of Array.from(element.style)) {
        if (property === "background" || property.startsWith("background-")) {
          element.style.removeProperty(property);
        }
      }
      if (element.style.length === 0) element.removeAttribute("style");
    }
  } else if (draft.body || (!signature.text && !signature.html)) {
    for (const line of draft.body.split(/\r?\n/)) {
      const paragraph = document.createElement("p");
      paragraph.dir = "auto";
      if (line) paragraph.textContent = line;
      else paragraph.append(document.createElement("br"));
      content.content.append(paragraph);
    }
  }
  if (signature.text || signature.html) {
    const block = document.createElement("div");
    block.dir = "auto";
    if (draft.html || draft.body) block.style.marginTop = "1em";
    if (signature.html) {
      block.innerHTML = signature.html;
    } else {
      for (const line of signature.text.split("\n")) {
        const row = document.createElement("div");
        row.dir = "auto";
        if (line) row.textContent = line;
        else row.append(document.createElement("br"));
        block.append(row);
      }
    }
    content.content.append(block);
  }
  return `<div style="font-size: ${size}px;">${content.innerHTML}</div>`;
}
