import { useState } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { HexColorPicker } from "react-colorful";
import { Modal } from "./components";

export const colorPalette = [
  "#7956ce",
  "#2679c3",
  "#008e85",
  "#488b42",
  "#c35e24",
  "#bf4676",
  "#ae8230",
  "#8f4ab8",
  "#5076a6",
  "#b9474a",
  "#38856d",
  "#716034",
  "#4265b3",
  "#bf5571",
  "#258297",
  "#80723c",
];

export function ColorPicker({
  id,
  label,
  value,
  onChange,
  showLabel = false,
}: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  showLabel?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const current = value.toLowerCase();
  const close = () => setDraft(null);
  return (
    <>
      <button
        id={id}
        type="button"
        className={
          showLabel ? "accent-swatch accent-picker" : "color-picker-trigger"
        }
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={draft !== null}
        onClick={() => setDraft(current)}
      >
        <span
          className="color-picker-sample"
          style={{ backgroundColor: value }}
          aria-hidden="true"
        />
        {showLabel && label}
      </button>
      {draft !== null &&
        createPortal(
          <Modal title={label} onClose={close} className="color-dialog">
            <form
              className="color-dialog-content"
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onChange(draft);
                close();
              }}
            >
              <HexColorPicker color={draft} onChange={setDraft} />
              <div
                className="color-dialog-swatches"
                role="group"
                aria-label="Color choices"
              >
                {colorPalette.map((color) => (
                  <button
                    type="button"
                    key={color}
                    aria-label={`Use ${color}`}
                    aria-pressed={draft === color}
                    style={{ backgroundColor: color }}
                    onClick={() => setDraft(color)}
                  >
                    {draft === color && <Check size={16} aria-hidden="true" />}
                  </button>
                ))}
              </div>
              <div className="form-footer">
                <span
                  className="color-picker-sample"
                  style={{ backgroundColor: draft }}
                  aria-hidden="true"
                />
                <button type="button" className="quiet" onClick={close}>
                  Cancel
                </button>
                <button className="primary">Apply color</button>
              </div>
            </form>
          </Modal>,
          document.body,
        )}
    </>
  );
}
