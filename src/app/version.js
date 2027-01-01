/**
 * The app's release version, shown in Settings, the shortcuts dialog, the account screens and
 * What's new. This is the only place it is set: package.json and the CHANGELOG.md heading must
 * match it (a unit test checks).
 */
export const APP_VERSION = "0.2.1";

/** "Version 0.2.1 (build 1a2b3c4)": the build is the start of the release hash in sw-manifest.js. */
export const buildLabel = () => `Version ${APP_VERSION} (build ${String(self.FIELDLINE_VERSION ?? "unknown").slice(0, 7)})`;
