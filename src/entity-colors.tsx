import {
  useEffect,
  useLayoutEffect,
  useState,
  type CSSProperties,
} from "react";
import { RotateCcw } from "lucide-react";
import { persist, stored } from "./data";

import { ColorPicker, colorPalette as palette } from "./color-picker";

const valid = (value: string | undefined) => /^#[\da-f]{6}$/i.test(value || "");
type Preferences = Record<string, { assigned: string; custom?: string }>;
export const localCalendarKey = "local-calendar";

function assign(keys: string[], preferences: Preferences) {
  const used = new Set(
    keys.flatMap((key) => {
      const { assigned, custom } = preferences[key] || {};
      return [assigned, custom].filter(valid);
    }),
  );
  let updated = preferences;
  for (const key of keys) {
    if (valid(updated[key]?.assigned)) continue;
    const available = palette.filter((color) => !used.has(color));
    let choice = available[Math.floor(Math.random() * available.length)];
    while (!choice || used.has(choice)) {
      choice =
        "#" +
        Math.floor(Math.random() * 0x1000000)
          .toString(16)
          .padStart(6, "0");
    }
    used.add(choice);
    updated = { ...updated, [key]: { assigned: choice } };
  }
  return updated;
}

export function useEntityColors(storageKey: string, keys: string[]) {
  const [preferences, setPreferences] = useState(() =>
    stored<Preferences>(storageKey, {}),
  );
  useLayoutEffect(() => {
    setPreferences((current) => assign(keys, current));
  }, [keys]);
  useEffect(() => {
    persist(storageKey, preferences);
  }, [storageKey, preferences]);
  return {
    color: (key: string) => {
      const preference = preferences[key];
      if (valid(preference?.custom)) return preference.custom!;
      return preference?.assigned ?? palette[0];
    },
    isCustom: (key: string) => valid(preferences[key]?.custom),
    set: (key: string, choice?: string) => {
      if (choice !== undefined && !valid(choice)) return;
      setPreferences((current) => {
        const next = assign([key, ...keys], current);
        return { ...next, [key]: { ...next[key], custom: choice } };
      });
    },
  };
}

export type EntityColors = ReturnType<typeof useEntityColors>;

export function entityStyle(color?: string) {
  return color ? ({ "--entity-color": color } as CSSProperties) : undefined;
}

export function EntityColorPicker({
  name,
  id,
  colors,
}: {
  name: string;
  id: string;
  colors: EntityColors;
}) {
  return (
    <span className="entity-color-picker">
      <ColorPicker
        label={`Color for ${name}`}
        value={colors.color(id)}
        onChange={(color) => colors.set(id, color)}
      />
      {colors.isCustom(id) && (
        <button
          className="tool"
          type="button"
          aria-label={`Reset color for ${name}`}
          title={`Reset color for ${name}`}
          onClick={() => colors.set(id)}
        >
          <RotateCcw size={14} />
        </button>
      )}
    </span>
  );
}
