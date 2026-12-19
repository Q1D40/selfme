import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { copyResourceText } from "./ResourceMenu.tsx";
import "./message-actions.css";

export type MessageActionProps = {
  read: () => string | Promise<string>;
  onQuote?: (text: string) => void;
  onReuse?: () => void;
  notice: (text: string) => void;
};
export function MessageActions({
  read,
  onQuote,
  onReuse,
  notice,
}: MessageActionProps) {
  const tr = useT();
  const execute = async (action: "copy" | "quote" | "reuse") => {
    try {
      if (action === "reuse") onReuse?.();
      else {
        const text = await read();
        if (!text.trim()) throw Error("这条消息已无法引用。");
        if (action === "copy") await copyResourceText(text, notice);
        else onQuote?.(text);
      }
    } catch (error) {
      notice(error instanceof Error ? error.message : "操作未能完成，请重试。");
    }
  };
  const action = (
    name: "copy" | "quote" | "reuse",
    icon: "copy" | "link" | "edit",
    label: string,
  ) => (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      data-tooltip={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void execute(name)}
    >
      <DesignIcon name={icon} />
    </button>
  );
  return (
    <span
      className="message-actions bubble-actions"
      role="group"
      aria-label={tr("消息操作")}
    >
      {action("copy", "copy", tr("复制"))}
      {onQuote && action("quote", "link", tr("引用到对话"))}
      {onReuse && action("reuse", "edit", tr("重新编辑"))}
    </span>
  );
}
