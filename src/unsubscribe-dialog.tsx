import { useMemo, useState } from "react";
import { ExternalLink, MailMinus, Send } from "lucide-react";
import { Modal } from "./components";
import { describeError, desktop, type Draft, type Mail } from "./data";
import { draftFromMailto } from "./mail-body";

type Action = {
  address: string;
  destination: string;
  email?: ReturnType<typeof draftFromMailto>;
};

function unsubscribeActions(links: string[]) {
  return links.flatMap<Action>((address) => {
    try {
      const url = new URL(address);
      if (url.protocol === "mailto:") {
        const email = draftFromMailto(address);
        return email.to ? [{ address, destination: email.to, email }] : [];
      }
      return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
        ? [{ address, destination: url.host }]
        : [];
    } catch {
      return [];
    }
  });
}

export function UnsubscribeDialog({ message, close, compose, feedback }: {
  message: Mail;
  close: () => void;
  compose: (draft: Partial<Draft>) => void;
  feedback: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = message.unsubscribe;
  const actions = useMemo(() => unsubscribeActions(options?.links ?? []), [options]);
  const oneClick = actions.find((action) => action.address === options?.oneClick);

  async function submit() {
    if (!desktop || !message.accountId || !oneClick || busy) return;
    setBusy(true);
    setError("");
    try {
      await desktop.core("unsubscribe", message.accountId, {
        folder: message.folder,
        uid: message.uid,
        unsubscribeUrl: oneClick.address,
      });
      close();
      feedback("Unsubscribe request sent");
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function openPage(address: string) {
    setError("");
    try {
      if (!desktop) throw new Error("The desktop app is required to open this unsubscribe page.");
      await desktop.openMailLink(address);
      close();
    } catch (reason) {
      setError(describeError(reason));
    }
  }

  return (
    <Modal title="Unsubscribe" onClose={() => { if (!busy) close(); }}>
      <p className="settings-description">Choose an unsubscribe method for {message.from || message.address}.</p>
      <div className="unsubscribe-actions" aria-busy={busy}>
        {oneClick && desktop && message.accountId && (
          <button type="button" className="quiet" disabled={busy} onClick={() => void submit()}>
            <MailMinus size={17} />
            <span>
              <strong>{busy ? "Sending request…" : "Verify and unsubscribe"}</strong>
              <small>Send a one-click request to {oneClick.destination}</small>
            </span>
          </button>
        )}
        {actions.map(({ address, destination, email }) => (
          <button
            key={address} type="button" className="quiet" disabled={busy}
            onClick={() => {
              if (email) {
                close();
                compose({
                  to: email.to,
                  subject: email.subject,
                  body: email.body,
                  accountId: message.accountId,
                  omitSignature: true,
                });
              } else {
                void openPage(address);
              }
            }}
          >
            {email ? <Send size={17} /> : <ExternalLink size={17} />}
            <span>
              <strong>{email ? "Draft unsubscribe email" : "Open unsubscribe page"}</strong>
              <small>{destination}</small>
            </span>
          </button>
        ))}
        {actions.length === 0 && <p className="settings-description">This message has no usable unsubscribe address.</p>}
      </div>
      {error && <p role="alert" className="settings-description">{error}</p>}
    </Modal>
  );
}
