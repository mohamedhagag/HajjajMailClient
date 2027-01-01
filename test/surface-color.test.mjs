import assert from "node:assert/strict";
import test from "node:test";
import { schemeFor } from "../src/surface-color.ts";

test("title bar text contrasts with the chosen color", () => {
  for (const color of ["#ffffff", "#f6c945", "#a1a1aa", "#4cb1f9"])
    assert.equal(schemeFor(color), "light", color);
  for (const color of ["#000000", "#2b2a5e", "#105bbc", "#991b1b"])
    assert.equal(schemeFor(color), "dark", color);
});
