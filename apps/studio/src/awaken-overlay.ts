import type {
  AwakenDetail,
  AwakenPhase,
  AwakenSignal,
} from "../../../packages/contracts/src/awaken.ts";
import { awakenMark, animateAwaken } from "./awaken-mark.ts";
import { phases } from "./awaken-copy.ts";
import type { AwakenLive } from "./awaken-live.ts";

export type OverlayState = {
  phase: AwakenPhase;
  zh: boolean;
  level: number;
  muted: boolean;
  sharing: boolean;
  detail?: AwakenDetail;
  gaze?: { x: number; y: number };
};
export type Anchor = "left" | "center" | "right";
export function dockAt(x: number, width: number): Anchor {
  return x < width * 0.31 ? "left" : x > width * 0.69 ? "right" : "center";
}
export function dockX(position: Anchor, width: number, w: number) {
  const center =
    position === "center" ? width / 2 : position === "left" ? 112 : width - 112;
  return Math.round(Math.max(0, Math.min(width - w, center - w / 2)));
}
export function answerCorner(
  x: number,
  y: number,
  width: number,
  height: number,
) {
  return { right: x < width * 0.5, bottom: y < height * 0.54 };
}
export type OverlayAction =
  | AwakenSignal
  | "write"
  | "blur"
  | "drag"
  | "drop"
  | "hideReply"
  | "replyHidden"
  | { height: number; x?: number; y?: number; width?: number };
type Emit = (event: OverlayAction) => void;

const style = `
.ao{font:13px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;color:#fafcfc;user-select:none;line-height:1.45;-webkit-app-region:no-drag;text-align:left;box-sizing:border-box;isolation:isolate;-webkit-font-smoothing:antialiased;--shell:linear-gradient(160deg,rgba(42,48,49,.97),rgba(19,23,24,.98));--shadow:0 4px 12px #07141428,0 1px 3px #07141428,inset 0 1px #ffffff15}
.ao *{box-sizing:border-box}.ao [hidden]{display:none!important}
.ao button{cursor:pointer;display:grid;place-items:center;flex:none;border:0;padding:0;background:transparent;font:inherit;color:inherit;border-radius:50%;width:28px;height:28px;transition:background .14s,color .14s}
.ao button:focus-visible{outline:2px solid #60e3ca;outline-offset:1px}
.ao button:hover{background:#ffffff22}
.ao button:active{background:#ffffff36}
.ao button svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.ao-top{width:100%;height:134px;display:flex;align-items:center;flex-direction:column;position:relative;justify-content:flex-start;pointer-events:none}
.ao-head{height:85px;display:grid;place-items:center;position:relative;pointer-events:auto;width:104px}
.ao-head:before{content:"";position:absolute;width:74px;height:74px;border-radius:50%;background:radial-gradient(ellipse at 38% 8%,#44605bea,#203431ed 52%,#101d1eef);border:1px solid #ffffff54;box-shadow:inset 0 1px 1px #ffffff38,inset 0 -2px 3px #05171435,0 3px 11px #081f1c32,0 1px 3px #0002;backdrop-filter:blur(15px)}
.ao .ao-eye{position:relative;width:65px;height:65px;overflow:visible;touch-action:none;cursor:grab;filter:drop-shadow(0 1px 1.5px #00191765)}
.ao-eye:active{cursor:grabbing}
.ao-eye path{stroke:#9effee62;stroke-width:1;stroke-linejoin:round;paint-order:stroke fill}
.ao .ao-exit{width:20px;height:20px;position:absolute;top:6px;left:4px;background:#25292af5;border:1px solid #ffffff40;box-shadow:var(--shadow);opacity:0;pointer-events:none;transition:opacity .16s}
.ao .ao-exit:hover{background:#46494a}
.ao .ao-exit svg{width:13px;height:13px;stroke-width:2.25}
.ao-capsule{pointer-events:auto;display:flex;align-items:center;gap:2px;padding:2px;border-radius:22px;background:var(--shell);border:1px solid #ffffff30;box-shadow:var(--shadow);margin-top:1px;max-width:calc(100% - 26px);min-height:32px}
.ao .ao-write{width:auto;min-width:70px;max-width:180px;height:26px;padding:0 12px;display:flex;justify-content:center;gap:6px;border-radius:16px;color:#f3f7f7}
.ao .ao-write svg{display:none;width:15px;height:15px;color:#ffb4a7;flex:none}
.ao .ao-write[data-muted=true] svg{display:block}
.ao-status{font-size:12px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-weight:500}
.ao-top:is(:hover,:focus-within) .ao-exit,.ao-top[data-writing=true] .ao-exit,.ao-top[data-paused=true] .ao-exit{opacity:1;pointer-events:auto}
.ao .ao-interrupt{color:white;background:#ffffff19;width:26px;height:26px}
.ao .ao-interrupt:hover{color:white;background:#d95249}
.ao .ao-mic[aria-pressed=true]{color:#ffa59a}
.ao .ao-mic[aria-busy=true]{color:#a1eadb;opacity:.8}
.ao .ao-resume,.ao .ao-submit{color:#0f2824;background:#52ebc4}
.ao .ao-resume{width:auto;min-width:26px;height:26px;padding:0 11px;border-radius:24px;font-size:12px}
.ao .ao-resume:hover,.ao .ao-submit:hover{background:#84ffda}
.ao .ao-submit:disabled{opacity:.35;cursor:default}
.ao-top[data-writing=true] .ao-capsule{width:calc(100% - 28px);padding:5px 7px}
.ao form{margin:0;display:flex;align-items:center;gap:5px;flex:1;min-width:0}
.ao form input{min-width:0;flex:1;background:transparent;color:white;font:inherit;font-size:14px;border:0;padding:0 6px;outline:none;user-select:text}
.ao form input::placeholder{color:#ffffff8f}
.ao-reply{padding:14px 16px;width:100%}
.ao-paper{position:relative;background:var(--shell);box-shadow:var(--shadow);border:1px solid #ffffff30;border-radius:24px;padding:20px 25px;overflow:hidden}
.ao-message{font-size:clamp(17px,4vw,22px);font-weight:480;letter-spacing:.003em;line-height:1.52;color:#f8faf9;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;overflow:auto;max-height:var(--limit,244px);margin:0;scrollbar-width:thin;scrollbar-color:#ffffff33 transparent}
.ao .ao-dismiss{position:absolute;right:5px;top:5px;width:21px;height:21px;color:#ffffffab;opacity:0}
.ao .ao-dismiss svg{width:14px;height:14px}
.ao-paper:hover .ao-dismiss,.ao .ao-dismiss:focus-visible{opacity:1}
.ao .ao-choice{margin:14px 0 0 auto;font-size:13px;border-radius:18px;padding:0 14px;height:32px;width:auto;background:#ffffff14;color:#8affe1}
.ao .ao-choice:hover{background:#ffffff21}
@media(prefers-reduced-motion:reduce){.ao *{transition:none!important}}
`;
const icons = {
  collapse: '<path d="M5.5 14.5 12 8l6.5 6.5"/>',
  exit: '<path d="M6 6l12 12M6 18L18 6"/>',
  mute: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10.5a7 7 0 0 0 14 0M12 18v4"/>',
  unmute:
    '<path d="M9 5a3 3 0 0 1 6 0v4M9 9v3a3 3 0 0 0 5 2M5 10a7 7 0 0 0 12 6M19 10v1M12 18v4M3 3l18 18"/>',
  resume: '<path d="M7 4l12 8-12 8Z" fill="currentColor"/>',
  interrupt:
    '<rect x="5.5" y="5.5" width="13" height="13" fill="currentColor" stroke="none" rx="3.5"/>',
  submit: '<path stroke-width="2.3" d="M12 19V5m-6 6 6-6 6 6"/>',
};
function icon(name: keyof typeof icons) {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24">' + icons[name] + "</svg>"
  );
}
function button(name: keyof typeof icons, cls: string = name) {
  return (
    '<button type="button" class="ao-' + cls + '">' + icon(name) + "</button>"
  );
}
function label(element: HTMLElement, value: string) {
  if (element.title !== value) {
    element.title = value;
    element.setAttribute("aria-label", value);
  }
}
export function iconData() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const g = canvas.getContext("2d")!;
  g.scale(5.12, 5.12);
  g.fillStyle = "#102925";
  g.beginPath();
  g.roundRect(9, 9, 82, 82, 19);
  g.fill();
  const mark = awakenMark(),
    gradient = g.createLinearGradient(34, 16, 60, 82);
  gradient.addColorStop(0, "#6affdb");
  gradient.addColorStop(1, "#00bc9d");
  g.fillStyle = gradient;
  g.translate(16, 16);
  g.scale(0.68, 0.68);
  g.fill(new Path2D(mark.rim));
  g.fill(new Path2D(mark.core), "evenodd");
  return canvas.toDataURL();
}
export function mountControls(root: HTMLElement, emit: Emit) {
  root.className = "ao ao-top";
  root.innerHTML =
    "<style>" +
    style +
    '</style><div class="ao-head"><svg class="ao-eye" viewBox="0 0 100 100" fill="url(#ao-green)"><defs><linearGradient id="ao-green" x1=".2" y1="0" x2=".7" y2="1"><stop stop-color="#48f6c5"/><stop offset=".5" stop-color="#09d3ac"/><stop offset="1" stop-color="#009f88"/></linearGradient></defs><path/><path fill-rule="evenodd"/></svg>' +
    button("exit") +
    '</div><div class="ao-capsule"><button type="button" class="ao-write"><span class="ao-status" role="status"></span>' +
    icon("unmute") +
    "</button>" +
    button("resume") +
    button("interrupt") +
    "<form hidden>" +
    button("collapse") +
    button("mute") +
    '<input autocomplete="off" maxlength="4000"/><button class="ao-submit" type="submit" disabled>' +
    icon("submit") +
    "</button></form></div>";
  const find = (name: string) =>
    root.querySelector<HTMLButtonElement>(".ao-" + name)!;
  const eye = root.querySelector<SVGSVGElement>(".ao-eye")!,
    status = root.querySelector<HTMLElement>(".ao-status")!;
  const input = root.querySelector("input")!,
    form = root.querySelector("form")!;
  const muted = find("mute");
  muted.classList.add("ao-mic");
  const meter = {
    level: 0,
    listen: false,
    active: false,
    gaze: undefined as OverlayState["gaze"],
  };
  const write = find("write");
  let writing = false,
    paused = false,
    drag = false,
    x = 0,
    y = 0;
  const stop = animateAwaken(eye, () => meter);
  function mode(edit: boolean) {
    if (writing === edit) return;
    writing = edit;
    root.dataset.writing = String(edit);
    form.hidden = !edit;
    write.hidden = edit || paused;
    emit(edit ? "write" : "blur");
    if (edit) input.focus();
    else input.blur();
  }
  function drop() {
    if (drag) emit("drop");
    drag = false;
  }
  eye.onpointerdown = (e) => {
    x = e.screenX;
    y = e.screenY;
    eye.setPointerCapture(e.pointerId);
  };
  eye.onpointermove = (e) => {
    if (
      eye.hasPointerCapture(e.pointerId) &&
      (drag || Math.hypot(e.screenX - x, e.screenY - y) > 4)
    ) {
      drag = true;
      emit("drag");
    }
  };
  eye.onlostpointercapture = drop;
  find("exit").onclick = () => emit("stop");
  find("resume").onclick = () => emit("resume");
  find("interrupt").onclick = () => emit("interrupt");
  muted.onclick = () => emit("toggleMute");
  write.onclick = () => mode(true);
  find("collapse").onclick = () => mode(false);
  input.oninput = () => {
    find("submit").disabled = !input.value.trim();
  };
  form.onkeydown = (e) => {
    // Only handle the chord inside our own text field. Other apps keep
    // their native bookmark, duplicate, or desktop shortcut.
    if (
      !e.isComposing &&
      !e.altKey &&
      !e.shiftKey &&
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === "d"
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && !muted.disabled) emit("toggleMute");
      return;
    }
    if (!e.isComposing && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      mode(false);
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    const text = input.value.trim();
    input.value = "";
    find("submit").disabled = true;
    mode(false);
    emit({ type: "type", text });
  };
  return {
    destroy: stop,
    collapse() {
      mode(false);
    },
    focus() {
      if (writing) input.focus();
    },
    update(s: OverlayState) {
      const { zh, phase } = s;
      paused = phase === "paused";
      if (paused) mode(false);
      meter.level = s.level;
      meter.listen = !!s.detail?.listening && !s.muted && !paused;
      meter.active =
        !!s.detail?.working || phase === "thinking" || phase === "acting";
      meter.gaze = s.gaze;
      root.dataset.paused = String(paused);
      write.hidden = paused || writing;
      find("resume").hidden = !paused;
      find("interrupt").hidden =
        paused || !s.detail?.working || phase === "confirm";
      label(find("exit"), zh ? "结束觉醒" : "End Awaken");
      label(find("interrupt"), zh ? "停止当前任务" : "Stop task");
      const resume = s.muted
        ? zh
          ? "恢复文字输入"
          : "Resume typing"
        : zh
          ? "恢复聆听"
          : "Resume listening";
      find("resume").textContent = resume;
      label(find("resume"), resume);
      label(find("collapse"), zh ? "收起" : "Collapse");
      label(find("submit"), zh ? "发送" : "Send");
      const offline = s.detail?.microphone === "offline";
      const reconnecting = s.detail?.microphone === "reconnecting";
      const opening = s.detail?.microphone === "opening" || reconnecting;
      const unavailable = s.detail?.microphone === "unavailable";
      const micStatus = offline
        ? zh
          ? "语音已断开"
          : "Voice disconnected"
        : reconnecting
          ? zh
            ? "正在重新连接"
            : "Reconnecting"
          : opening
            ? zh
              ? "正在开启麦克风"
              : "Starting mic"
            : unavailable
              ? zh
                ? "麦克风不可用"
                : "Mic unavailable"
              : "";
      input.placeholder = offline
        ? zh
          ? "输入文字或点击麦克风重连"
          : "Type or click the mic to reconnect"
        : unavailable
          ? zh
            ? "麦克风不可用，仍可输入文字"
            : "Mic unavailable. You can still type."
          : zh
            ? "想让 SelfMe 做什么？"
            : "Message SelfMe";
      input.setAttribute("aria-label", input.placeholder);
      if (muted.getAttribute("aria-busy") !== String(opening))
        muted.setAttribute("aria-busy", String(opening));
      if (muted.getAttribute("aria-pressed") !== String(s.muted)) {
        muted.setAttribute("aria-pressed", String(s.muted));
        muted.innerHTML = icon(s.muted ? "unmute" : "mute");
        write.dataset.muted = String(s.muted);
      }
      label(
        muted,
        offline
          ? zh
            ? "重新连接语音"
            : "Reconnect voice"
          : reconnecting
            ? zh
              ? "取消重新连接"
              : "Cancel reconnect"
            : opening
              ? zh
                ? "取消开启麦克风"
                : "Cancel starting mic"
              : unavailable
                ? zh
                  ? "重试开启麦克风"
                  : "Retry microphone"
                : s.muted
                  ? zh
                    ? "开启麦克风"
                    : "Turn on microphone"
                  : zh
                    ? "关闭麦克风"
                    : "Turn off microphone",
      );
      const caption =
        (phase === "muted" && micStatus) || phases[phase][zh ? 0 : 1];
      const hint = zh ? "输入文字或设置麦克风" : "Type or mute the microphone";
      label(write, caption + " · " + hint);
      if (status.textContent !== caption) status.textContent = caption;
    },
  };
}
export function mountReply(root: HTMLElement, emit: Emit) {
  root.className = "ao ao-reply";
  root.innerHTML =
    "<style>" +
    style +
    '</style><div class="ao-paper">' +
    button("exit", "dismiss") +
    '<p class="ao-message" role="status"></p><button class="ao-choice" type="button" hidden></button></div>';
  const content = root.querySelector("p")!,
    choice = root.querySelector<HTMLButtonElement>(".ao-choice")!;
  const close = root.querySelector<HTMLElement>(".ao-dismiss")!;
  let awaiting = false;
  let turn = -1,
    action: AwakenDetail["action"],
    timer: ReturnType<typeof setTimeout> | undefined;
  const observer = new ResizeObserver(() =>
    emit({ height: Math.ceil(root.getBoundingClientRect().height) }),
  );
  observer.observe(root);
  function expire() {
    clearTimeout(timer);
    if (!action && !awaiting)
      timer = setTimeout(
        () => emit("hideReply"),
        Math.min(60000, Math.max(9000, content.textContent!.length * 175)),
      );
  }
  root.onmouseenter = () => clearTimeout(timer);
  root.onmouseleave = expire;
  close.onclick = () => emit(action === "draft" ? "dismiss" : "hideReply");
  choice.onclick = () =>
    emit(
      action === "draft" ? "insert" : action === "resume" ? "recheck" : "stay",
    );
  return {
    destroy() {
      clearTimeout(timer);
      observer.disconnect();
    },
    update(s: OverlayState) {
      const { detail: d, zh } = s;
      if (!d?.text) return;
      awaiting = !!d.awaitingAnswer;
      close.hidden = d.action === "resume";
      label(close, zh ? "收起回复" : "Hide reply");
      if (
        turn === d.turn &&
        content.textContent === d.text &&
        action === d.action
      )
        return;
      const fresh = turn !== d.turn;
      const bottom =
        !fresh &&
        content.scrollHeight - content.clientHeight - content.scrollTop < 12;
      action = d.action;
      turn = d.turn ?? 0;
      choice.hidden = !action || (action === "resume" && !d.recheck);
      choice.textContent =
        action === "draft"
          ? zh
            ? "放入对话"
            : "Insert in chat"
          : action === "resume"
            ? zh
              ? "我已处理，检查结果"
              : "Done, check the result"
            : zh
              ? "保持连接"
              : "Stay connected";
      content.textContent = d.text;
      if (bottom) content.scrollTop = content.scrollHeight;
      else if (fresh) content.scrollTop = 0;
      if (!root.matches(":hover")) expire();
    },
  };
}

// The private workbench mounts the same isolated controls without touching OS windows.
export function previewOverlay(
  container: HTMLElement,
  live: AwakenLive,
  zh: boolean,
) {
  const panel = document.createElement("div"),
    reply = document.createElement("div");
  container.append(panel, reply);
  panel.style.position = reply.style.position = "absolute";
  reply.style.width = "min(512px, 95vw)";
  reply.style.bottom = "28px";
  reply.style.right = "24px";
  let anchor: Anchor = "center",
    editing = false,
    hidden: number | undefined;
  function position() {
    const w = Math.min(innerWidth, editing ? 436 : 266);
    panel.style.width = w + "px";
    panel.style.left = dockX(anchor, innerWidth, w) + "px";
  }
  const move = (e: PointerEvent) => {
    if (e.buttons === 1 && (e.target as Element).closest(".ao-eye")) {
      anchor = dockAt(e.clientX, innerWidth);
      position();
    }
  };
  const send = (action: OverlayAction) => {
    if (action === "drag" || action === "drop" || action === "replyHidden")
      return;
    if (action === "write" || action === "blur") {
      editing = action === "write";
      position();
      return;
    }
    if (action === "hideReply") {
      hidden = live.detail().turn;
      reply.hidden = true;
      return;
    }
    if (typeof action === "object" && "height" in action) return;
    live.control(action);
  };
  const controls = mountControls(panel, send),
    answer = mountReply(reply, send);
  function update() {
    const state = {
      ...live.state,
      zh,
      level: live.meter.level,
      detail: live.detail(),
    };
    controls.update(state);
    reply.hidden =
      !state.detail.text ||
      (!state.detail.action && hidden === state.detail.turn);
    if (!reply.hidden) answer.update(state);
  }
  container.addEventListener("pointermove", move);
  window.addEventListener("resize", position);
  position();
  update();
  const t = setInterval(update, 60);
  return () => {
    clearInterval(t);
    controls.destroy();
    answer.destroy();
    container.removeEventListener("pointermove", move);
    window.removeEventListener("resize", position);
    container.replaceChildren();
  };
}
