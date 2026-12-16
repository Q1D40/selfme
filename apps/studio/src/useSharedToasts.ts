import { useT } from "./localization.tsx";
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import "./design-ui-runtime.js";
import { captureAppFocus, restoreAppFocus } from "./focus-modality.ts";

export interface ToastMessage {
  text: string;
  action?: () => void;
  label?: string;
}
type Controller = ReturnType<Window["SelfMeUIRuntime"]["toasts"]["create"]>;
/** The workbench and app render the same toast DOM and use the same timers. */
export function useSharedToasts(
  toast: ToastMessage | null,
  setToast: Dispatch<SetStateAction<ToastMessage | null>>,
  confirmationOpen: boolean,
) {
  const tr = useT();
  const controller = useRef<Controller | null>(null);
  useEffect(() => {
    const next = window.SelfMeUIRuntime.toasts.create({
      icon(name) {
        const svg = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg",
          ),
          use = document.createElementNS(svg.namespaceURI, "use");
        svg.setAttribute("class", "ui-icon");
        svg.setAttribute("aria-hidden", "true");
        use.setAttribute("href", "#i-" + name);
        svg.append(use);
        return svg;
      },
      captureFocus: captureAppFocus,
      restoreFocus: restoreAppFocus,
    });
    controller.current = next;
    return () => {
      controller.current = null;
      next.dispose();
    };
  }, []);
  useEffect(() => {
    if (!toast || confirmationOpen || !controller.current) return;
    const notice = controller.current.show(
      tr(toast.text),
      toast.action ? "neutral" : "info",
      {
        actionLabel: toast.label ? tr(toast.label) : undefined,
        onAction: toast.action,
        onDismiss: () =>
          setToast((current) => (current === toast ? null : current)),
      },
    );
    return () => notice.dismiss();
  }, [toast, setToast, confirmationOpen, tr]);
}
