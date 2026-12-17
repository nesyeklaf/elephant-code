const { app } = require("electron");
const os = require("node:os");
const path = require("node:path");

// A launch from another T3 terminal inherits that instance's server and thread.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("T3CODE_") || key === "VITE_DEV_SERVER_URL") delete process.env[key];
}
process.env.T3CODE_HOME = path.join(os.homedir(), ".t3-elephant");
process.env.T3CODE_DESKTOP_APP_USER_MODEL_ID = "com.t3tools.t3code.elephant";
process.env.T3CODE_DISABLE_AUTO_UPDATE = "true";

// Clerk claims the renderer scheme as a Windows URL handler during initialization.
// Keep t3code:// internal to this profile and leave the installed handler alone.
app.setAsDefaultProtocolClient = () => false;
require("./apps/desktop/dist-electron/boot.cjs");
