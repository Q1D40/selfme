export const releaseIdentity = {
  id: "ai.selfme.desktop",
  name: "SelfMe",
  directory: "SelfMe",
} as const;

export const developmentIdentity = {
  id: "ai.selfme.desktop.dev",
  name: "SelfMe Dev",
  directory: "SelfMe-dev",
} as const;

// A packaged development build shares the source profile, but must still
// enforce packaged renderer, IPC and navigation restrictions.
export function desktopIdentity(packaged: boolean, channel?: string) {
  return !packaged || channel === "development"
    ? developmentIdentity
    : releaseIdentity;
}
