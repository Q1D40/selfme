import {
  type Area,
  type DesktopFrame,
  VisualError,
} from "./awaken-decision.ts";
import { areaKey } from "./awaken-execution.ts";

type Redirect = { foregroundDisplay: Area };

// All comparisons use the helper's coordinate space. In particular, Windows
// monitor rectangles are physical pixels and can have a negative origin.
export async function indicatedFrame(
  current: () => Area,
  observe: () => Promise<DesktopFrame | Redirect>,
  relocate: (area: Area) => boolean,
): Promise<DesktopFrame> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = areaKey(current());
    const result = await observe();
    if (before !== areaKey(current())) throw new VisualError("obscured");
    if (!("foregroundDisplay" in result)) {
      if (areaKey(result.bounds) !== before) throw new VisualError("obscured");
      return result;
    }
    // Never return pixels obtained before moving the indicator. If the
    // target disappeared or presentation was deferred, discard the turn.
    const destination = result.foregroundDisplay;
    if (!relocate(destination) || areaKey(current()) !== areaKey(destination))
      throw new VisualError("focus");
  }
  throw new VisualError("obscured");
}
