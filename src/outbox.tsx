import { useState } from "react";
import { Clock3, RefreshCw, Trash2 } from "lucide-react";
import { Empty } from "./components";
import { describeError, desktop, messageTime, type OutboxEntry } from "./data";

const statusLabels = {
  pending: "Queued",
  sending: "Sending",
  failed: "Needs attention",
  uncertain: "Delivery uncertain",
};

export function Outbox({ entries }: { entries: OutboxEntry[] }) {
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  async function act(action: "retry" | "cancel", entry: OutboxEntry) {
    if (!desktop || busy) return;
    const key = `${entry.id}:${action}`;
    if (
      (action === "cancel" || entry.status === "uncertain") &&
      confirm !== key
    ) {
      setConfirm(key);
      return;
    }
    setBusy(entry.id);
    setError("");
    try {
      await desktop.outboxAction(action, entry.id, confirm === key);
      setConfirm("");
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy("");
    }
  }
  return (
    <section className="organizer outbox-page">
      <div className="organizer-header">
        <div>
          <h1>Outbox</h1>
          <p>Mail waiting for a connection or a delivery decision.</p>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="organizer-list">
        {!entries.length ? (
          <Empty
            title="Outbox is empty"
            detail="Queued mail will appear here."
          />
        ) : (
          entries.map((entry) => (
            <div key={entry.id} className="organizer-row outbox-row">
              <span className="empty-icon">
                <Clock3 size={19} />
              </span>
              <div className="row-main">
                <strong>{entry.subject || "(No subject)"}</strong>
                <small>
                  To {entry.to} · {messageTime(entry.date)}
                </small>
                <small>
                  {statusLabels[entry.status]}
                  {entry.error && ` · ${entry.error}`}
                </small>
                {confirm === `${entry.id}:retry` && (
                  <small>
                    Check your Sent folder first. Retrying may deliver a
                    duplicate.
                  </small>
                )}
              </div>
              <div className="outbox-actions">
                <button
                  className="quiet"
                  disabled={!!busy || entry.status === "sending"}
                  onClick={() => void act("retry", entry)}
                >
                  <RefreshCw size={14} />
                  {confirm === `${entry.id}:retry` ? "Confirm retry" : "Retry"}
                </button>
                <button
                  className="quiet danger"
                  disabled={!!busy || entry.status === "sending"}
                  onClick={() => void act("cancel", entry)}
                >
                  <Trash2 size={14} />
                  {confirm === `${entry.id}:cancel`
                    ? "Confirm cancel"
                    : "Cancel"}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
