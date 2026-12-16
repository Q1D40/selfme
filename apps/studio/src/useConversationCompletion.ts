import { useEffect, useState, type RefObject } from "react";
import type { Snapshot } from "../../../packages/contracts/src/contracts.ts";
import { useAppClient } from "./runtime.tsx";

export function useConversationCompletion({
  conversationId,
  sequence,
  enabled,
  anchorId,
  viewport,
  content,
  onSnapshot,
}: {
  conversationId?: string;
  sequence?: number;
  enabled: boolean;
  anchorId?: string;
  viewport: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  onSnapshot: (snapshot: Snapshot) => void;
}) {
  const client = useAppClient();
  const [seen, setSeen] = useState<number>();

  useEffect(() => {
    const scroll = viewport.current;
    const transcript = content.current;
    if (
      !enabled ||
      !conversationId ||
      sequence === undefined ||
      !scroll ||
      !transcript
    )
      return;
    let frame: number | null = null;
    let requested = false;
    let disposed = false;

    const check = () => {
      frame = null;
      if (
        requested ||
        document.visibilityState !== "visible" ||
        !document.hasFocus()
      )
        return;
      if (
        Array.from(
          document.querySelectorAll(
            'dialog[open], [role="dialog"][aria-modal="true"]',
          ),
        ).some((dialog) => dialog.getClientRects().length > 0)
      )
        return;
      const viewportRect = scroll.getBoundingClientRect();
      if (!viewportRect.height || !viewportRect.width) return;

      if (anchorId) {
        const anchor = document.getElementById(anchorId);
        if (!anchor || !transcript.contains(anchor)) return;
        const bounds = anchor.getBoundingClientRect();
        if (
          !bounds.height ||
          !bounds.width ||
          bounds.bottom <= viewportRect.top ||
          bounds.top >= viewportRect.bottom ||
          bounds.right <= viewportRect.left ||
          bounds.left >= viewportRect.right
        )
          return;
      } else {
        // The transcript ends before the extra space reserved for new replies.
        const bottom = transcript.getBoundingClientRect().bottom;
        if (bottom <= viewportRect.top || bottom > viewportRect.bottom + 1)
          return;
      }

      requested = true;
      setSeen(sequence);
      void client
        .send({
          type: "conversation.completion.seen",
          conversationId,
          sequence,
        })
        .then((reply) => {
          if (!reply.ok) throw Error(reply.error);
          onSnapshot(reply.value.snapshot);
        })
        .catch(() => {
          requested = false;
          if (!disposed)
            setSeen((current) => (current === sequence ? undefined : current));
        });
    };

    function schedule() {
      if (frame !== null || requested) return;
      // A conversation can open on a particular older message. Wait for the
      // viewport's own scroll and focus to settle before treating it as read.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(check);
      });
    }
    const geometry = new ResizeObserver(schedule);
    geometry.observe(scroll);
    geometry.observe(transcript);
    scroll.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("focus", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      disposed = true;
      if (frame !== null) cancelAnimationFrame(frame);
      geometry.disconnect();
      scroll.removeEventListener("scroll", schedule);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [
    anchorId,
    client,
    content,
    conversationId,
    enabled,
    onSnapshot,
    sequence,
    viewport,
  ]);

  return seen === sequence ? seen : undefined;
}
