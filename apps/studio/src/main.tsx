import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./App.tsx";
import "./app-shell.css";
import { desktopVoiceInput } from "./voice-input.ts";
import { applyRestoredBackupUI } from "./backup-ui-state.ts";

const client = window.selfme!;

async function startStudio() {
  try {
    const restored = await client.backups?.restoredUI();
    if (restored?.ok && restored.value)
      applyRestoredBackupUI(
        window.localStorage,
        restored.value.revision,
        restored.value.data,
      );
  } catch (error) {
    console.error("[SelfMe Backup]", error);
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App
        client={client}
        storage={window.localStorage}
        desktopMessageRouting
        voiceInput={
          client.voiceInput ? desktopVoiceInput(client.voiceInput) : undefined
        }
      />
    </StrictMode>,
  );
}
void startStudio();
