import type {
  AwakenPhase,
  AwakenFailure,
} from "../../../packages/contracts/src/awaken.ts";
import type { LiveView } from "./awaken-live.ts";
export const connecting: Record<
  NonNullable<LiveView["progress"]>,
  [string, string]
> = {
  permission: ["正在检查权限", "Checking permissions"],
  device: ["正在准备麦克风", "Starting the microphone"],
  network: ["正在连接 OpenAI", "Connecting to OpenAI"],
  media: ["正在建立语音通话", "Starting the voice session"],
};
export const phases: Record<AwakenPhase, [string, string]> = {
  connecting: ["正在连接", "Connecting"],
  listening: ["正在听", "Listening"],
  thinking: ["正在处理", "Processing"],
  acting: ["正在操作", "Taking action"],
  speaking: ["正在朗读", "Reading aloud"],
  sharing: ["正在听", "Listening"],
  confirm: ["已拟好草稿", "Draft ready"],
  muted: ["麦克风已关", "Mic off"],
  paused: ["已暂停", "Paused"],
};
export const notices: Record<
  NonNullable<LiveView["notice"]> | AwakenFailure,
  [string, string]
> = {
  invalid: [
    "密钥无效。请粘贴完整的 OpenAI API 密钥。",
    "Paste a valid, complete OpenAI API key.",
  ],
  access: [
    "此项目无权使用觉醒所需的模型。请检查 OpenAI 项目权限。",
    "Check model access for your OpenAI project.",
  ],
  quota: [
    "API 额度不足。请查看 OpenAI 的余额与用量上限。",
    "Check your API balance and usage limits.",
  ],
  busy: [
    "当前有其他操作占用，或已达到请求上限。请稍后再试。",
    "Another session may be active or rate limited. Try again shortly.",
  ],
  network: [
    "无法连接 OpenAI。请检查网络后重试。",
    "Couldn’t reach OpenAI. Check your network and try again.",
  ],
  storage: [
    "无法使用系统安全存储。请解锁系统后重试。",
    "Secure storage is unavailable. Unlock your device and try again.",
  ],
  microphone: [
    "请允许 SelfMe 使用麦克风，然后重试。",
    "Allow microphone access for SelfMe, then try again.",
  ],
  device: [
    "没有接收到麦克风音频。请检查输入设备和权限。",
    "Check your microphone and input permissions.",
  ],
  connection: [
    "实时连接中断。已停止共享和操作，重新连接后请核对进度。",
    "Connection lost. Sharing and control stopped. Check progress before continuing.",
  ],
  closed: [
    "实时连接已结束。请确认当前进度后再继续。",
    "The session ended. Check progress before continuing.",
  ],
  locked: [
    "屏幕已锁定。解锁后可重新开始。",
    "Unlock the screen to start again.",
  ],
  timeout: [
    "连接超时或长时间没有交互，觉醒已结束。",
    "Awaken ended after a timeout or inactivity.",
  ],
  protocol: [
    "OpenAI 未能完成这次请求。请检查实时模型权限后重试。",
    "OpenAI couldn’t complete the request. Check Live model access and retry.",
  ],
  expired: [
    "目标窗口或权限已变更。请检查权限后重新开启觉醒。",
    "Window or access changed. Check permissions before restarting Awaken.",
  ],
  limit: [
    "本次连接已达上限，可重新开始。",
    "Session limit reached. Start again to continue.",
  ],
  window: [
    "未能访问应用。请检查权限，或先切到要操作的窗口。",
    "Check permissions or bring the target window to the front.",
  ],
  cancelled: ["已取消本次操作。", "Action cancelled."],
  video: [
    "暂时看不到屏幕。仍可用语音或文字提问。",
    "Video unavailable. Sharing stopped. You can keep talking.",
  ],
  playback: [
    "无法播放回应。请检查输出设备后重新连接。",
    "Couldn’t play the reply. Check your output device and reconnect.",
  ],
  voiceLost: [
    "语音连接已断开。可以继续打字，或点击麦克风重新连接。",
    "Voice disconnected. Keep typing or click the mic to reconnect.",
  ],
  interrupted: [
    "已打断。可以直接说下一步。",
    "Interrupted. Tell SelfMe what to do next.",
  ],
  draft: [
    "已放入对话输入框，确认后即可发送。",
    "Draft inserted. Review it before sending.",
  ],
  draftBlocked: [
    "当前输入框暂时无法接收这段文字。可缩短内容后重试。",
    "The current composer can’t accept this draft. Try a shorter draft or retry later.",
  ],
  chatChanged: [
    "已切换对话，草稿未放入。",
    "Chat changed. The draft wasn’t inserted.",
  ],
  stillWaiting: [
    "页面还没有响应，已停下，避免重复操作。",
    "The screen hasn’t responded. I stopped to avoid repeating the action.",
  ],
  manualClose: [
    "窗口还开着。请先处理应用里的提示，再检查结果。",
    "The window is still open. Handle the app prompt, then check the result.",
  ],
  manualQuit: [
    "没有退出应用，未能确认退出操作。",
    "I couldn’t confirm the quit action. The app is still open.",
  ],
  manualSend: [
    "请亲自核对并发送。已停止收音和共享画面。",
    "Review and send it yourself. Microphone and screen sharing are paused.",
  ],
  manualAccess: [
    "请处理当前的权限或验证提示。麦克风和屏幕共享已暂停。",
    "Respond to the permission or verification prompt. Microphone and screen sharing are paused.",
  ],
  handoff: [
    "这一步需要你亲自处理。已停止收音和共享画面。",
    "Please handle this step yourself. Microphone and screen sharing are paused.",
  ],
  focus: [
    "窗口已切换，已停下这一步。",
    "The window changed. I stopped this step.",
  ],
  takeover: ["你已接手操作。", "You took control."],
  ambiguous: [
    "还没确认你的意思，这一步没有执行。",
    "I couldn’t resolve that choice. I left this step untouched.",
  ],
  unavailable: [
    "没有找到已打开的窗口。请先显示要操作的窗口。",
    "No open window found. Bring the one you want into view.",
  ],
  unverifiedDraft: [
    "没能核对当前对话和输入的内容，未发送。",
    "I couldn’t verify the conversation and draft. Nothing was sent.",
  ],
  launcherAmbiguous: [
    "有多个同名应用，没能确定要打开哪一个。",
    "I found multiple apps with that name and couldn’t tell which one to open.",
  ],
  browserUnavailable: [
    "没找到指定的浏览器。可以换一个，或说「用系统默认浏览器打开」。",
    "I couldn’t find that browser. Try a different one or say “use my default browser.”",
  ],
  webAddress: [
    "没能确认网站地址，网页还没打开。",
    "I couldn’t verify the web address. The page hasn’t been opened.",
  ],
  webLaunch: [
    "已请求打开网页，还没看到浏览器窗口。",
    "I asked the browser to open the page but couldn’t see its window.",
  ],
  webUnconfirmed: [
    "浏览器已打开，还没看到目标网页。",
    "The browser is open, but the requested page isn’t visible yet.",
  ],
  noTarget: [
    "没能定位到目标，操作未完成。",
    "I couldn’t locate the target. The task is incomplete.",
  ],
  pointer: [
    "无法显示指针，已停止操作。",
    "The pointer couldn’t appear. No input was sent.",
  ],
  obscured: [
    "目标已移动或被遮挡，已停止操作。",
    "The target moved or was covered. No input was sent.",
  ],
  closePending: [
    "还没确认应用是否已退出。",
    "I couldn’t verify that the app quit.",
  ],
  windowClosePending: [
    "还没确认窗口是否已关闭。",
    "I couldn’t confirm that the window closed.",
  ],
  denied: ["未执行这项操作。", "Action declined."],
  uncertain: [
    "还没确认操作结果，已停止后续动作。",
    "I couldn’t confirm the result, so I stopped before the next step.",
  ],
  speechIncomplete: [
    "刚才那句话没听完整，请再说一次。",
    "I missed part of that. Could you say it again?",
  ],
  interruptedAfterInput: [
    "没能确认最终结果，已停止后续操作。之前的操作可能已生效。",
    "The response was interrupted. Earlier actions may have taken effect. I couldn’t verify the result.",
  ],
  stalled: [
    "这次等待时间过长，已停止操作。",
    "The request timed out. Further actions stopped.",
  ],
  stoppedSharing: [
    "已停止共享，语音仍可用。",
    "Sharing stopped. You can keep talking.",
  ],
  resumed: [
    "已恢复共享。请告诉 SelfMe 从哪里继续。",
    "Sharing resumed. Tell SelfMe where to continue.",
  ],
};
