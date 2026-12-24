import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
  type ComponentType,
} from "react";
import type { DesktopAPI } from "../../../packages/contracts/src/contracts.ts";
import type { PreviewDocument } from "./PreviewPanel.tsx";
import type { RunningMessageRouting } from "./running-message-routing.ts";
import type { StudioVoiceInput } from "./voice-input.ts";

export type StudioRequest =
  | {
      type: "navigate";
      view:
        | "projects"
        | "settings"
        | "experts"
        | "workbenches"
        | "skills"
        | "plugins"
        | "connectors";
      section?:
        "general" | "roles" | "tools" | "browser" | "desktop" | "updates";
    }
  | { type: "preview"; document: PreviewDocument }
  | { type: "appearance"; theme: "system" | "dark" | "light" }
  | { type: "outline"; projectId: string };

export interface WebSurfaceProps {
  id: string;
  title: string;
  url: string;
  visible: boolean;
}

/** Host capabilities are injected at the entry point, never selected by a view. */
export interface StudioRuntime {
  client: DesktopAPI;
  storage?: Storage;
  onRequest?: (listener: (request: StudioRequest) => void) => () => void;
  WebSurface?: ComponentType<WebSurfaceProps>;
  runningMessages?: RunningMessageRouting;
  desktopMessageRouting?: boolean;
  voiceInput?: StudioVoiceInput;
  awakenTransport?: () => import("./awaken-rtc.ts").LiveTransport;
}

const Runtime = createContext<StudioRuntime | null>(null);

export function StudioProvider({
  runtime,
  children,
}: {
  runtime: StudioRuntime;
  children: ReactNode;
}) {
  return <Runtime.Provider value={runtime}>{children}</Runtime.Provider>;
}

export function useStudioRuntime() {
  const runtime = useContext(Runtime);
  if (!runtime) throw new Error("SelfMe 界面连接尚未初始化。");
  return runtime;
}

export const useAppClient = () => useStudioRuntime().client;
export const useAppStorage = () => useStudioRuntime().storage;

export function useUIPreferences() {
  const storage = useAppStorage();
  return useMemo(
    () => ({
      read<T>(key: string, fallback: T): T {
        try {
          return JSON.parse(storage?.getItem(key) ?? "null") ?? fallback;
        } catch {
          return fallback;
        }
      },
      write(key: string, value: unknown) {
        try {
          storage?.setItem(key, JSON.stringify(value));
        } catch {
          // UI preferences may be unavailable; accepted work is owned by the core.
        }
      },
    }),
    [storage],
  );
}
