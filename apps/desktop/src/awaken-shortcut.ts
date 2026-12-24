import type { AwakenShortcutChoice } from "../../../packages/contracts/src/awaken.ts";

interface ShortcutRegistry {
  register(binding: string, run: () => void): boolean;
  unregister(binding: string): void;
}

// Opt in on this device only. A collision must not disable the previous key
// or unregister an accelerator owned by a different feature.
export class AwakenShortcut {
  private binding?: string;
  constructor(
    private readonly shortcuts: ShortcutRegistry,
    private readonly toggle: () => void,
  ) {}
  configure(choice: AwakenShortcutChoice) {
    const binding =
      choice === "off"
        ? undefined
        : choice === "space"
          ? "Control+Shift+Space"
          : "Control+Shift+F8";
    if (this.binding === binding) return true;
    try {
      if (binding && !this.shortcuts.register(binding, this.toggle))
        return false;
    } catch {
      return false;
    }
    const old = this.binding;
    this.binding = binding;
    if (old) this.shortcuts.unregister(old);
    return true;
  }
  close() {
    this.configure("off");
  }
}
