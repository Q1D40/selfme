import { useEffect } from "react";
import { installAppFocusModality } from "./focus-modality.ts";
import "./focus-modality.css";

/** Install at the application root, above conditional pages. */
export function useAppFocusModality() {
  useEffect(() => installAppFocusModality(), []);
}
