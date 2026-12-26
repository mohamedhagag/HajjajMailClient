const fs = require("node:fs/promises");
const path = require("node:path");
const {
  readRegistration,
  registrationFile,
  requireGmail,
} = require("../desktop/oauth-registration.cjs");

const project = path.resolve(__dirname, "..");
const source = process.env.HAJJAJ_OAUTH_REGISTRATION_FILE;
const registrationsForBuild = () => readRegistration(project, source);

if (require.main === module) {
  try {
    requireGmail(registrationsForBuild());
    console.log("The Gmail app registration is configured.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = async function packageOAuth(context) {
  const { gmail } = registrationsForBuild();
  if (gmail) {
    const resources = context.packager.getResourcesDir(context.appOutDir);
    await fs.writeFile(
      path.join(resources, registrationFile),
      JSON.stringify({ gmail }),
    );
  }
};
