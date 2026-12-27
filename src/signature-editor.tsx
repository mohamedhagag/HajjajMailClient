import { Extension, Mark, Node } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { Bold, ImagePlus, Italic, Link2, List, ListOrdered, Redo2, Strikethrough, Underline, Undo2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { describeError } from "./data";
import { prepareSignature, sanitizeSignatureHtml, SignaturePreview } from "./signature";

const maxHtml = 1024 * 1024;
const imageAttributes = ["src", "alt", "width", "height", "style", "title"];
const SignatureImage = Node.create({
  name: "signatureImage",
  inline: true,
  group: "inline",
  atom: true,
  draggable: true,
  addAttributes: () => Object.fromEntries(
    imageAttributes.map((attribute) => [attribute, { default: null }]),
  ),
  parseHTML: () => [{ tag: "img[src]" }],
  renderHTML: ({ HTMLAttributes }) => ["img", HTMLAttributes],
});

const InlineSignatureStyle = Mark.create({
  name: "inlineSignatureStyle",
  addAttributes: () => ({ style: { default: null } }),
  parseHTML: () => [{ tag: "span[style]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
});

const SignatureStyles = Extension.create({
  name: "signatureStyles",
  addGlobalAttributes: () => [{
    types: ["paragraph", "heading", "blockquote", "bulletList", "orderedList", "listItem", "link", "table", "tableCell", "tableHeader"],
    attributes: {
      style: { default: null },
      align: { default: null },
    },
  }],
});

async function readLogo(file: File) {
  if (!/^image\/(?:png|jpeg|gif|webp)$/.test(file.type))
    throw new Error("Choose a PNG, JPEG, GIF, or WebP image.");
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose an image under 10 MB.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("This image could not be opened.");
  });
  try {
    const scale = Math.min(1, 400 / bitmap.width, 160 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return {
      src: canvas.toDataURL("image/png"),
      alt: file.name.replace(/\.[^.]+$/, "").slice(0, 100) || "Logo",
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    bitmap.close();
  }
}

type EditorProps = { html: string; onChange: (html: string) => void };

function VisualSignature({ html, onChange }: EditorProps) {
  const files = useRef<HTMLInputElement>(null);
  const [inserting, setInserting] = useState(false);
  const [imageError, setImageError] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [linkError, setLinkError] = useState("");
  const [content] = useState(() => sanitizeSignatureHtml(html));
  const editor = useEditor({
    content,
    textDirection: "auto",
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: false, linkOnPaste: false },
        codeBlock: false,
      }),
      TableKit,
      SignatureImage,
      InlineSignatureStyle,
      SignatureStyles,
    ],
    editorProps: {
      attributes: { "aria-label": "Signature text", role: "textbox", "aria-multiline": "true" },
      transformPastedHTML: sanitizeSignatureHtml,
    },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
  });
  const active = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor?.isActive("bold"),
      italic: editor?.isActive("italic"),
      underline: editor?.isActive("underline"),
      strike: editor?.isActive("strike"),
      bulletList: editor?.isActive("bulletList"),
      orderedList: editor?.isActive("orderedList"),
    }),
  });
  if (!editor) return null;

  const tools = [
    { title: "Bold", icon: Bold, pressed: active?.bold, run: () => editor.chain().focus().toggleBold().run() },
    { title: "Italic", icon: Italic, pressed: active?.italic, run: () => editor.chain().focus().toggleItalic().run() },
    { title: "Underline", icon: Underline, pressed: active?.underline, run: () => editor.chain().focus().toggleUnderline().run() },
    { title: "Strikethrough", icon: Strikethrough, pressed: active?.strike, run: () => editor.chain().focus().toggleStrike().run() },
    { title: "Bulleted list", icon: List, pressed: active?.bulletList, run: () => editor.chain().focus().toggleBulletList().run() },
    { title: "Numbered list", icon: ListOrdered, pressed: active?.orderedList, run: () => editor.chain().focus().toggleOrderedList().run() },
    { title: "Undo", icon: Undo2, pressed: undefined, run: () => editor.chain().focus().undo().run() },
    { title: "Redo", icon: Redo2, pressed: undefined, run: () => editor.chain().focus().redo().run() },
  ];
  function applyLink() {
    if (!editor || link === null) return;
    if (!link.trim()) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setLink(null);
      return;
    }
    let url: URL;
    try {
      url = new URL(link.trim());
      if (!["https:", "http:", "mailto:", "tel:"].includes(url.protocol)) throw new Error();
    } catch {
      setLinkError("Enter an HTTP, HTTPS, mailto, or tel link.");
      return;
    }
    if (editor.state.selection.empty && !editor.isActive("link")) {
      editor.chain().focus().insertContent({
        type: "text", text: link.trim(), marks: [{ type: "link", attrs: { href: url.href } }],
      }).run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href: url.href }).run();
    }
    setLink(null);
  }
  async function insertLogo(file: File) {
    const current = editor;
    if (!current) return;
    setInserting(true);
    setImageError("");
    try {
      const attrs = await readLogo(file);
      if (current.isDestroyed) return;
      if (current.getHTML().length + attrs.src.length + 512 > maxHtml)
        throw new Error("Remove an image before inserting another logo.");
      current.chain().focus().insertContent({ type: "signatureImage", attrs }).run();
    } catch (error) {
      setImageError(describeError(error));
    } finally {
      setInserting(false);
    }
  }

  return (
    <div className="signature-visual rich-compose">
      <div className="format-bar" role="group" aria-label="Signature formatting">
        {tools.map(({ title, icon: Icon, pressed, run }) => (
          <button
            key={title} type="button" className={pressed ? "tool format-active" : "tool"}
            title={title} aria-label={title} aria-pressed={pressed}
            onMouseDown={(event) => event.preventDefault()} onClick={run}
          >
            <Icon size={16} />
          </button>
        ))}
        <button
          type="button" className="tool" title="Insert link" aria-label="Insert link" aria-expanded={link !== null}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setLinkError("");
            setLink(link === null ? String(editor.getAttributes("link").href ?? "") : null);
          }}
        >
          <Link2 size={16} />
        </button>
        <button
          type="button" className="tool format-labelled" disabled={inserting}
          onMouseDown={(event) => event.preventDefault()} onClick={() => files.current?.click()}
        >
          <ImagePlus size={16} /> {inserting ? "Inserting…" : "Insert logo"}
        </button>
        <input
          ref={files} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void insertLogo(file);
          }}
        />
      </div>
      {link !== null && (
        <div className="format-link">
          <input
            type="text" value={link} aria-label="Link address" placeholder="https://"
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyLink();
              }
            }}
          />
          <button type="button" className="quiet" onClick={applyLink}>Apply link</button>
          {linkError && <span role="alert">{linkError}</span>}
        </div>
      )}
      {imageError && <p className="settings-description" role="alert">{imageError}</p>}
      <EditorContent editor={editor} />
    </div>
  );
}

export function SignatureEditor({ html, onChange }: EditorProps) {
  const [showSource, setShowSource] = useState(false);
  const preview = useMemo(
    () => showSource ? prepareSignature({ signatureHtml: html }) : null,
    [showSource, html],
  );
  return (
    <div className="signature-editor">
      <div className="signature-mode" role="group" aria-label="Signature editor mode">
        <button type="button" className="quiet" aria-pressed={!showSource} onClick={() => setShowSource(false)}>Visual</button>
        <button type="button" className="quiet" aria-pressed={showSource} onClick={() => setShowSource(true)}>HTML</button>
      </div>
      {showSource ? (
        <>
          <textarea
            aria-label="HTML signature" className="signature-source" dir="ltr"
            spellCheck={false} rows={5} maxLength={maxHtml}
            placeholder={'<strong>Your name</strong><br>Company'}
            value={html} onChange={(event) => onChange(event.target.value)}
          />
          {preview?.html && (
            <div className="account-signature-preview" role="group" aria-label="HTML signature preview">
              <SignaturePreview signature={preview} />
            </div>
          )}
        </>
      ) : <VisualSignature html={html} onChange={onChange} />}
    </div>
  );
}
