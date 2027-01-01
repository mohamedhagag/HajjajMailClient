/** The color scheme whose text is easiest to read on a background color. */
export function schemeFor(color: string): "light" | "dark" {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const value = parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  // Dark text (#18181b) and white text contrast equally at this luminance.
  return (luminance + 0.05) ** 2 > 1.05 * 0.0592 ? "light" : "dark";
}

/** The background an element is drawn with, as #rrggbb. */
export function surfaceColor(selector: string): string {
  const element = document.querySelector(selector);
  const context = document.createElement("canvas").getContext("2d");
  if (!element || !context) return "#ffffff";
  context.fillStyle = getComputedStyle(element).backgroundColor;
  context.fillRect(0, 0, 1, 1);
  return `#${[...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}
