import DOMPurify from "dompurify";

const drawsBorder = (table: Element) =>
  Number.parseFloat(table.getAttribute("border") ?? "0") > 0 ||
  [table, ...table.querySelectorAll("th, td")].some((element) =>
    /border(?:-(?:top|right|bottom|left|width))?\s*:\s*(?!0|none)/i.test(
      element.getAttribute("style") ?? "",
    ),
  );

// Newsletters use tables for layout. In the editor those would become grids of boxes.
function flattenLayoutTables(root: ParentNode) {
  for (const table of [...root.querySelectorAll("table")].reverse()) {
    const isData =
      table.getAttribute("role") !== "presentation" &&
      !table.querySelector("table") &&
      (table.querySelector("th") || drawsBorder(table));
    if (isData) continue;
    const content = document.createDocumentFragment();
    for (const cell of table.querySelectorAll("caption, th, td")) {
      // A nested data table stays intact inside its parent cell.
      if (cell.closest("table") !== table) continue;
      const block = document.createElement("div");
      block.append(...cell.childNodes);
      if (block.textContent?.trim()) content.append(block);
    }
    table.replaceWith(content);
  }
}

/** The original message as editable rich text, below an empty line for the reply. */
export function quotedHtml(attribution: string, html: string | null | undefined, text: string) {
  const quote = document.createElement("blockquote");
  const body =
    html &&
    DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: ["style", "form", "input", "button", "img", "picture", "audio", "video"],
      RETURN_DOM_FRAGMENT: true,
    });
  if (body) {
    for (const element of body.querySelectorAll<HTMLElement>("[style], [hidden]"))
      if (element.hidden || element.style.display === "none") element.remove();
    flattenLayoutTables(body);
    if (body.textContent?.trim()) quote.append(body);
  }
  if (!quote.hasChildNodes()) {
    for (const line of text.split("\n")) {
      const paragraph = document.createElement("p");
      paragraph.textContent = line;
      quote.append(paragraph);
    }
  }
  const heading = document.createElement("p");
  heading.textContent = attribution;
  return `<p></p>${heading.outerHTML}${quote.outerHTML}`;
}
