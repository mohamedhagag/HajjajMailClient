import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import type { Node as EditorNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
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
  PilcrowLeft,
  PilcrowRight,
  WholeWord,
  Grid3x3,
} from "lucide-react";
import type { Draft } from "./data";
import { composerFontSize, FontSizeSelect } from "./composer-font-size";

const cellStyle =
  "border: 1px solid #a3a0ad; padding: 6px 8px; vertical-align: top;";

const AutomaticParagraphDirection = Extension.create({
  name: "automaticParagraphDirection",
  addProseMirrorPlugins() {
    const cached = new WeakMap<EditorNode, "rtl" | "ltr">();
    const probe = document.createElement("textarea");
    probe.hidden = true;
    probe.dir = "auto";
    return [
      new Plugin({
        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, position) => {
              if (node.type.name !== "paragraph" || node.attrs.dir !== "auto")
                return;
              let direction = cached.get(node);
              if (!direction) {
                const content = node.textContent;
                if (!content) return;
                // Resolve first-strong direction even when Chromium keeps a stale
                // direction on a contenteditable paragraph after its text changes.
                probe.value = content;
                if (!probe.isConnected) document.body.append(probe);
                direction = probe.matches(":dir(rtl)") ? "rtl" : "ltr";
                cached.set(node, direction);
              }
              decorations.push(
                Decoration.node(position, position + node.nodeSize, {
                  style: `direction: ${direction};`,
                }),
              );
            });
            probe.remove();
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

export function RichComposer({
  draft,
  onChange,
  onFontSizeChange,
}: {
  draft: Draft;
  onChange: (body: string, html?: string) => void;
  onFontSizeChange: (size: number) => void;
}) {
  const fontSize = composerFontSize(draft.fontSize);
  const [editingLink, setEditingLink] = useState(false);
  const [editingTable, setEditingTable] = useState(false);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const editor = useEditor({
    textDirection: "auto",
    // Replies already have a recipient, so start above the quoted message.
    autofocus: draft.inReplyTo && draft.to ? "start" : false,
    extensions: [
      AutomaticParagraphDirection,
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
      TableKit.configure({
        table: { HTMLAttributes: { style: "border-collapse: collapse;" } },
        tableCell: { HTMLAttributes: { style: cellStyle } },
        tableHeader: { HTMLAttributes: { style: cellStyle } },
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
    onUpdate: ({ editor }) => {
      const { firstChild, childCount } = editor.state.doc;
      const emptyDefault =
        editor.isEmpty &&
        childCount === 1 &&
        firstChild?.type.name === "paragraph" &&
        firstChild.attrs.dir === "auto";
      onChange(
        editor.getText({ blockSeparator: "\n" }),
        emptyDefault ? undefined : editor.getHTML(),
      );
    },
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
      direction: editor?.state.selection.$from.parent.attrs.dir,
      table: editor?.isActive("table"),
      mergeCells: editor?.can().mergeCells(),
      splitCell: editor?.can().splitCell(),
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
        !["https:", "http:", "mailto:", "tel:", "sms:"].includes(url.protocol) ||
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
      setLinkError("Enter an HTTP, HTTPS, mailto, tel, or sms link.");
    }
  }
  const tableActions = [
    {
      label: "Rows",
      actions: [
        {
          label: "Insert row above",
          run: () => editor.chain().focus().addRowBefore().run(),
        },
        {
          label: "Insert row below",
          run: () => editor.chain().focus().addRowAfter().run(),
        },
        {
          label: "Delete row",
          run: () => editor.chain().focus().deleteRow().run(),
        },
      ],
    },
    {
      label: "Columns",
      actions: [
        {
          label: "Insert column before",
          run: () => editor.chain().focus().addColumnBefore().run(),
        },
        {
          label: "Insert column after",
          run: () => editor.chain().focus().addColumnAfter().run(),
        },
        {
          label: "Delete column",
          run: () => editor.chain().focus().deleteColumn().run(),
        },
      ],
    },
    {
      label: "Cells",
      actions: [
        {
          label: "Toggle header row",
          run: () => editor.chain().focus().toggleHeaderRow().run(),
        },
        {
          label: "Merge cells",
          disabled: !active?.mergeCells,
          run: () => editor.chain().focus().mergeCells().run(),
        },
        {
          label: "Split cell",
          disabled: !active?.splitCell,
          run: () => editor.chain().focus().splitCell().run(),
        },
      ],
    },
  ];
  return (
    <div className="rich-compose">
      <div className="format-bar" role="group" aria-label="Message formatting">
        <FontSizeSelect
          label="Message font size"
          value={fontSize}
          onChange={onFontSizeChange}
        />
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
        <div
          className="format-direction"
          role="group"
          aria-label="Text direction"
        >
          {(
            [
              {
                direction: "auto",
                label: "Auto",
                title: "Detect text direction automatically",
                icon: WholeWord,
              },
              {
                direction: "ltr",
                label: "LTR",
                title: "Left to right",
                icon: PilcrowRight,
              },
              {
                direction: "rtl",
                label: "RTL",
                title: "Right to left",
                icon: PilcrowLeft,
              },
            ] as const
          ).map(({ direction, label, title, icon: Icon }) => (
            <button
              key={direction}
              type="button"
              className={`tool format-labelled ${active?.direction === direction ? "format-active" : ""}`}
              aria-pressed={active?.direction === direction}
              title={title}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editor.chain().focus().setTextDirection(direction).run()
              }
            >
              <Icon size={16} /> {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="tool format-labelled"
          aria-expanded={editingTable}
          title="Table actions"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setEditingLink(false);
            setEditingTable(!editingTable);
          }}
        >
          <Grid3x3 size={16} /> Table
        </button>
        <button
          type="button"
          className="tool"
          title="Insert link"
          aria-label="Insert link"
          aria-expanded={editingLink}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setEditingTable(false);
            setLink(String(editor.getAttributes("link").href || ""));
            setLinkError("");
            setEditingLink(!editingLink);
          }}
        >
          <Link2 size={16} />
        </button>
      </div>
      {editingTable && (
        <div className="format-table" role="group" aria-label="Table actions">
          {active?.table ? (
            <>
              {tableActions.map((group) => (
                <div
                  key={group.label}
                  className="format-table-group"
                  role="group"
                  aria-label={group.label}
                >
                  <strong>{group.label}</strong>
                  {group.actions.map(({ label, disabled, run }) => (
                    <button
                      key={label}
                      type="button"
                      className="quiet"
                      disabled={disabled}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={run}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ))}
              <button
                type="button"
                className="quiet danger"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => editor.chain().focus().deleteTable().run()}
              >
                Delete table
              </button>
            </>
          ) : (
            <button
              type="button"
              className="quiet"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                editor
                  .chain()
                  .focus()
                  .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                  .run()
              }
            >
              Insert 3 × 3 table
            </button>
          )}
        </div>
      )}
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
      <EditorContent editor={editor} style={{ fontSize }} />
    </div>
  );
}
