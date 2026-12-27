const minute = 60_000;
const pauses = [5, 30, 120, 360].map((value) => value * minute);

// Repeating a rejected password can lock the mailbox, so background sign-ins back off
// until the saved credentials change, the person syncs manually, or the pause ends.
function createLoginGuard(now = Date.now) {
  const paused = new Map();

  function check(account) {
    const entry = paused.get(account.id);
    if (!entry) return;
    if (entry.secret !== account.secret) {
      paused.delete(account.id);
      return;
    }
    if (now() < entry.until) {
      const error = new Error(
        `${account.email} could not sign in. Update the account in Settings → Accounts, or choose Sync mail to try again.`,
      );
      error.code = "sign-in-paused";
      throw error;
    }
  }

  return {
    check,
    rejected(account) {
      const previous = paused.get(account.id);
      const failures = previous?.secret === account.secret ? previous.failures + 1 : 1;
      paused.set(account.id, {
        secret: account.secret,
        failures,
        until: now() + pauses[Math.min(failures, pauses.length) - 1],
      });
    },
    accepted: (id) => paused.delete(id),
    // Allows one attempt without forgetting how often sign-in has failed.
    allowOnce(id) {
      const entry = paused.get(id);
      if (entry) entry.until = now();
    },
  };
}

module.exports = { createLoginGuard };
