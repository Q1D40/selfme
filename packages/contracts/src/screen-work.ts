export interface ScreenWorkState {
  locked: boolean;
  pauseTasks: boolean;
}

export const TASK_PAUSED_BY_LOCK = "锁屏时已暂停任务。";
export const TASK_REQUIRES_UNLOCK = "请先解锁电脑，再继续任务。";
