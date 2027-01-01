import { useMemo, useState } from "react";
import { Folder, Search } from "lucide-react";
import { Modal } from "./components";
import { describeError } from "./data";
import { folderLabel, type FolderEntry } from "./folders";

export type Confirmation = {
  title: string;
  detail: string;
  action: string;
  run: () => Promise<void>;
};

export function ConfirmDialog({ request, close }: {
  request: Confirmation;
  close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request.run();
      close();
    } catch (reason) {
      setError(describeError(reason));
      setBusy(false);
    }
  }
  return (
    <Modal title={request.title} onClose={() => { if (!busy) close(); }}>
      <p className="settings-description">{request.detail}</p>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="confirm-actions">
        <button type="button" className="quiet" autoFocus disabled={busy} onClick={close}>
          Cancel
        </button>
        <button type="button" className="quiet danger" disabled={busy} onClick={() => void confirm()}>
          {busy ? "Please wait…" : request.action}
        </button>
      </div>
    </Modal>
  );
}

export function MoveDialog({ count, folders, close, move }: {
  count: number;
  folders: FolderEntry[];
  close: () => void;
  move: (folder: FolderEntry) => void;
}) {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return folders.filter((folder) => folderLabel(folder).toLowerCase().includes(needle));
  }, [folders, query]);
  return (
    <Modal title={count === 1 ? "Move message" : `Move ${count} messages`} onClose={close}>
      <form
        className="move-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (matches[0]) move(matches[0]);
        }}
      >
        <label className="move-search">
          <Search size={15} aria-hidden="true" />
          <input
            autoFocus
            aria-label="Find a folder"
            placeholder="Find a folder"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="move-folders">
          {matches.map((folder) => (
            <button key={folder.name} type="button" dir="auto" onClick={() => move(folder)}>
              <Folder size={16} aria-hidden="true" />
              {folder.name.toUpperCase() === "INBOX" ? "Inbox" : folderLabel(folder)}
            </button>
          ))}
          {matches.length === 0 && <p className="settings-description">No matching folders.</p>}
        </div>
      </form>
    </Modal>
  );
}
