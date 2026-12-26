const fs = require("node:fs/promises");
const path = require("node:path");
const {
  readRegistration,
  registrationFile,
  requireGmail,
} = require("../desktop/oauth-registration.cjs");
const { brokerFile, brokerUrl } = require("../desktop/gmail-broker.cjs");

const project = path.resolve(__dirname, "..");
const source = process.env.HAJJAJ_OAUTH_REGISTRATION_FILE;
const registrationsForBuild = () => readRegistration(project, source);
const configuredBroker = () => {
  const url = process.env.HAJJAJ_GMAIL_BROKER_URL;
  return url ? brokerUrl(url) : null;
};

if (require.main === module) {
  try {
    if (configuredBroker()) {
      console.log("The hosted Gmail sign-in service is configured.");
    } else {
      requireGmail(registrationsForBuild());
      console.log("The Gmail app registration is configured.");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = async function packageOAuth(context) {
  const resources = context.packager.getResourcesDir(context.appOutDir);
  const url = configuredBroker();
  if (url) {
    await fs.writeFile(path.join(resources, brokerFile), JSON.stringify({ url }));
    return;
  }
  const { gmail } = registrationsForBuild();
  if (gmail) {
    await fs.writeFile(
      path.join(resources, registrationFile),
      JSON.stringify({ gmail }),
    );
  }
};
