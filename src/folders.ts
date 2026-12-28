export type FolderEntry = {
  name: string;
  label?: string;
  delimiter?: string | null;
  attributes: string[];
};
export type SpecialFolder = "Sent" | "Drafts" | "Archive" | "Spam" | "Trash";

const roleNames: Record<string, SpecialFolder> = {
  sent: "Sent",
  drafts: "Drafts",
  archive: "Archive",
  junk: "Spam",
  trash: "Trash",
};
const commonNames: Record<SpecialFolder, string[]> = {
  Sent: ["sent", "sent items", "sent messages", "sent mail"],
  Drafts: ["drafts"],
  Archive: ["archive", "archives"],
  Spam: ["spam", "junk", "junk e-mail", "junk email", "junk mail", "bulk mail"],
  Trash: ["trash", "deleted items", "deleted messages"],
};
const quietRoles = new Set(["all", "flagged", "important"]);
const quietNames = new Set(["all", "allmail", "all mail", "flagged"]);

const roles = (folder: FolderEntry) =>
  folder.attributes.map((value) => value.toLowerCase().replace(/^\\/, ""));

const leaf = (folder: FolderEntry) => {
  const name = folderLabel(folder);
  const delimiter = folder.delimiter ?? "/";
  return ((delimiter && name.split(delimiter).at(-1)) || name).toLowerCase();
};

export const folderLabel = (folder: FolderEntry) => folder.label ?? folder.name;

export const selectableFolder = (folder: FolderEntry) =>
  !roles(folder).some((role) => role === "noselect" || role === "nonexistent");

/** The folder's purpose. A role assigned by the server beats its name. */
export function specialFolder(folder: FolderEntry): SpecialFolder | null {
  const assigned = roles(folder);
  for (const role of assigned) if (Object.hasOwn(roleNames, role)) return roleNames[role];
  if (assigned.some((role) => quietRoles.has(role))) return null;
  const name = leaf(folder);
  for (const [special, names] of Object.entries(commonNames))
    if (names.includes(name)) return special as SpecialFolder;
  return null;
}

export const receivesMail = (folder: FolderEntry) =>
  !specialFolder(folder) &&
  !roles(folder).some((role) => quietRoles.has(role)) &&
  !quietNames.has(leaf(folder));

/** Finds the server folder behind a sidebar entry such as Archive or Spam. */
export function findFolder(folders: FolderEntry[], name: string) {
  const selectable = folders.filter(selectableFolder);
  if (Object.hasOwn(commonNames, name)) {
    const matches = selectable.filter((folder) => specialFolder(folder) === name);
    const assigned = matches.find((folder) =>
      roles(folder).some((role) => roleNames[role] === name),
    );
    // Gmail has no archive folder. Moving a message to All Mail archives it.
    const allMail =
      name === "Archive"
        ? selectable.find((folder) => roles(folder).includes("all"))
        : undefined;
    return assigned ?? matches[0] ?? allMail;
  }
  return (
    selectable.find((folder) => folder.name === name) ??
    selectable.find((folder) => folder.name.toLowerCase() === name.toLowerCase())
  );
}

/** The newest message a person has had the chance to see in a folder. */
export type SeenMail = { generation?: string; uid: number };
type Arrival = { id: string; uid?: number; read: boolean; messageId?: string };

const newestMail = (messages: Arrival[]): SeenMail =>
  messages.reduce<SeenMail>(
    (newest, { id, uid = 0 }) =>
      uid > newest.uid ? { uid, generation: id.slice(0, id.lastIndexOf(":")) } : newest,
    { uid: 0 },
  );

/** Whether new mail in this folder deserves attention. Copies, sent mail and trash do not. */
export function highlightsNewMail(folder: FolderEntry) {
  const special = specialFolder(folder);
  if (special === "Sent" || special === "Drafts" || special === "Trash") return false;
  return special !== null || receivesMail(folder);
}

/** Counts unread messages that arrived after the folder was last open. */
export const newMailCount = (messages: Arrival[] = [], seen?: SeenMail) =>
  seen ? messages.filter((item) => !item.read && (item.uid ?? 0) > seen.uid).length : 0;

/** Marks everything in the folder as seen. */
export function seeMail(messages: Arrival[] = [], seen?: SeenMail): SeenMail {
  const newest = newestMail(messages);
  const renumbered = seen?.generation && newest.generation && seen.generation !== newest.generation;
  return !seen || renumbered || newest.uid > seen.uid ? newest : seen;
}

/**
 * Updates what counts as seen after a sync. The first sync and a renumbered folder
 * start from what is there. Messages the person moved here are not new to them.
 */
export function trackMail(
  messages: Arrival[],
  seen: SeenMail | undefined,
  movedHere: (messageId: string) => boolean,
): SeenMail {
  const latest = seeMail(messages, seen);
  if (!seen || latest === seen || latest.uid <= seen.uid) return latest;
  if (seen.generation && seen.generation !== latest.generation) return latest;
  let uid = seen.uid;
  const arrived = messages
    .filter((item) => (item.uid ?? 0) > seen.uid)
    .sort((a, b) => a.uid! - b.uid!);
  for (const item of arrived) {
    if (!item.messageId || !movedHere(item.messageId)) break;
    uid = item.uid!;
  }
  return uid === seen.uid ? seen : { uid, generation: latest.generation };
}
