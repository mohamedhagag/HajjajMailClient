const { Resolver } = require("node:dns").promises;

async function discoveryRecords(
  account,
  resolver = new Resolver({ timeout: 1000, tries: 1 }),
) {
  const mailboxDomain = account.email.split("@").at(-1);
  const domains = [mailboxDomain, account.imapHost].filter(
    (domain, index, all) =>
      /^[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(domain) &&
      all.indexOf(domain) === index,
  );
  const services = ["caldav", "carddav"];
  const groups = await Promise.all(
    domains.flatMap((domain) =>
      services.map(async (service) => {
        const name = `_${service}s._tcp.${domain}`;
        const [servers, txt] = await Promise.all([
          resolver.resolveSrv(name).catch(() => []),
          resolver.resolveTxt(name).catch(() => []),
        ]);
        const path =
          txt
            .flat()
            .find((value) => value.startsWith("path=/"))
            ?.slice(5) ?? `/.well-known/${service}`;
        return servers
          .sort((a, b) => a.priority - b.priority || b.weight - a.weight)
          .slice(0, 3)
          .map((server) => ({ host: server.name, port: server.port, path }));
      }),
    ),
  );
  return groups.flat();
}

function davUrl(value) {
  if (!value) return "";
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Enter an HTTPS DAV URL without embedded credentials.");
  }
  url.hash = "";
  return url.href;
}

module.exports = { discoveryRecords, davUrl };
