import type { Mail } from "./data";

type Addressed = Pick<Mail, "address" | "to" | "cc" | "replyTo">;

// Some senders write Reply-To: Support team@example.org without angle brackets.
const bareAddress = (value: string) =>
  (value.trim().split(/\s+/).reverse().find((part) => part.includes("@")) ?? value)
    .replace(/^<|>$/g, "")
    .trim();

const unique = (addresses: string[]) => [
  ...new Map(addresses.map((address) => [address.toLowerCase(), address])).values(),
];

/** Who a reply goes to. A Reply-To address always takes the sender's place. */
export function replyRecipients(item: Addressed, mode: "reply" | "all", own: string[]) {
  const mine = new Set(own.map((address) => address.toLowerCase()));
  const requested = unique((item.replyTo ?? []).map(bareAddress).filter(Boolean));
  // Replying to a message you sent continues the conversation with its recipients.
  const sent = !requested.length && mine.has(item.address.toLowerCase());
  const others = (item.to ?? []).filter((address) => !mine.has(address.toLowerCase()));
  const to = requested.length
    ? requested
    : sent && others.length
      ? unique(others)
      : [item.address];
  const skip = new Set([...mine, ...to.map((address) => address.toLowerCase())]);
  const cc =
    mode === "all"
      ? unique([...(item.to ?? []), ...(item.cc ?? [])]).filter(
          (address) => !skip.has(address.toLowerCase()),
        )
      : [];
  return { to: to.join(", "), cc: cc.join(", ") };
}
