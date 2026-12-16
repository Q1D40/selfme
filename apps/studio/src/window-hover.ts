/** A returning window may receive pointermove without a new pointerover. */
export function watchWindowHover(
  enter: (event: PointerEvent) => void,
  leave: () => void,
) {
  const cancel = () => document.removeEventListener("pointermove", resume);
  function resume(event: PointerEvent) {
    if (!event.buttons && event.pointerType !== "touch") enter(event);
  }
  const over = (event: PointerEvent) => {
    cancel();
    enter(event);
  };
  const blur = () => {
    cancel();
    document.removeEventListener("pointerover", over);
    leave();
  };
  const focus = () => {
    document.addEventListener("pointerover", over);
    document.addEventListener("pointermove", resume, { once: true });
  };
  document.addEventListener("pointerover", over);
  document.addEventListener("pointerdown", cancel, true);
  document.addEventListener("keydown", cancel, true);
  window.addEventListener("blur", blur);
  window.addEventListener("focus", focus);
  return () => {
    cancel();
    document.removeEventListener("pointerover", over);
    document.removeEventListener("pointerdown", cancel, true);
    document.removeEventListener("keydown", cancel, true);
    window.removeEventListener("blur", blur);
    window.removeEventListener("focus", focus);
  };
}
