import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useState } from "react";
import {
  Link2,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  List,
  ListOrdered,
  Quote,
  Undo2,
  Redo2,
} from "lucide-react";
import type { Draft } from "./data";

export function RichComposer({
  draft,
  onChange,
}: {
  draft: Draft;
  onChange: (body: string, html?: string) => void;
}) {
  const [editingLink, setEditingLink] = useState(false);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: {
          openOnClick: false,
          defaultProtocol: "https",
          autolink: false,
          linkOnPaste: false,
        },
        codeBlock: false,
        heading: false,
        horizontalRule: false,
      }),
    ],
    content:
      draft.html ||
      (draft.body
        ? {
            type: "doc",
            content: draft.body.split("\n").map((line) => ({
              type: "paragraph",
              ...(line ? { content: [{ type: "text", text: line }] } : {}),
            })),
          }
        : undefined),
    editorProps: {
      attributes: {
        "aria-label": "Message body",
        role: "textbox",
        "aria-multiline": "true",
        "data-placeholder": "Write your message…",
      },
    },
    onUpdate: ({ editor }) =>
      onChange(
        editor.getText({ blockSeparator: "\n" }),
        editor.isEmpty ? undefined : editor.getHTML(),
      ),
  });
  const active = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor?.isActive("bold"),
      italic: editor?.isActive("italic"),
      underline: editor?.isActive("underline"),
      strike: editor?.isActive("strike"),
      bulleted: editor?.isActive("bulletList"),
      numbered: editor?.isActive("orderedList"),
      quote: editor?.isActive("blockquote"),
    }),
  });
  if (!editor) return null;
  const tools = [
    {
      label: "Bold",
      icon: Bold,
      pressed: active?.bold,
      perform: () => editor.chain().focus().toggleBold().run(),
    },
    {
      label: "Italic",
      icon: Italic,
      pressed: active?.italic,
      perform: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      label: "Underline",
      icon: Underline,
      pressed: active?.underline,
      perform: () => editor.chain().focus().toggleUnderline().run(),
    },
    {
      label: "Strikethrough",
      icon: Strikethrough,
      pressed: active?.strike,
      perform: () => editor.chain().focus().toggleStrike().run(),
    },
    {
      label: "Bulleted list",
      icon: List,
      pressed: active?.bulleted,
      perform: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      label: "Numbered list",
      icon: ListOrdered,
      pressed: active?.numbered,
      perform: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      label: "Quote",
      icon: Quote,
      pressed: active?.quote,
      perform: () => editor.chain().focus().toggleBlockquote().run(),
    },
    {
      label: "Undo",
      icon: Undo2,
      pressed: undefined,
      perform: () => editor.chain().focus().undo().run(),
    },
    {
      label: "Redo",
      icon: Redo2,
      pressed: undefined,
      perform: () => editor.chain().focus().redo().run(),
    },
  ];
  function applyLink() {
    if (!editor) return;
    if (!link.trim()) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setEditingLink(false);
      return;
    }
    try {
      const url = new URL(link.trim());
      if (
        !["https:", "http:", "mailto:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw new Error();
      if (editor.state.selection.empty && !editor.isActive("link")) {
        editor
          .chain()
          .focus()
          .insertContent({
            type: "text",
            text: link.trim(),
            marks: [{ type: "link", attrs: { href: url.href } }],
          })
          .run();
      } else {
        editor
          .chain()
          .focus()
          .extendMarkRange("link")
          .setLink({ href: url.href })
          .run();
      }
      setEditingLink(false);
    } catch {
      setLinkError("Enter an https, http, or mailto link.");
    }
  }
  return (
    <div className="rich-compose">
      <div className="format-bar" role="group" aria-label="Message formatting">
        {tools.map(({ label, icon: Icon, pressed, perform }) => (
          <button
            key={label}
            type="button"
            className={`tool ${pressed ? "format-active" : ""}`}
            title={label}
            aria-label={label}
            aria-pressed={pressed}
            onMouseDown={(event) => event.preventDefault()}
            onClick={perform}
          >
            <Icon size={16} />
          </button>
        ))}
        <button
          type="button"
          className="tool"
          title="Insert link"
          aria-label="Insert link"
          aria-expanded={editingLink}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setLink(String(editor.getAttributes("link").href || ""));
            setLinkError("");
            setEditingLink(!editingLink);
          }}
        >
          <Link2 size={16} />
        </button>
      </div>
      {editingLink && (
        <div className="format-link">
          <input
            aria-label="Link address"
            autoFocus
            value={link}
            placeholder="https://example.com"
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                applyLink();
              }
            }}
          />
          <button type="button" className="quiet" onClick={applyLink}>
            {link ? "Apply link" : "Remove link"}
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              setEditingLink(false);
              editor.commands.focus();
            }}
          >
            Cancel
          </button>
          {linkError && (
            <span className="error" role="alert">
              {linkError}
            </span>
          )}
        </div>
      )}
      <EditorContent editor={editor} />
    </div>
  );
}
