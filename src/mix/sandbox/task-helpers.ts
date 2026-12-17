import type { Context } from '../context/next';
import { parseTasksForNotify } from '../tasks/notify';

type TaskContext = Pick<Context, 'getTaskFileContent' | 'setTasksContent' | 'notifyUserTaskInfo'>;

/** 任务读取和通知始终使用宿主传入的 context。 */
export function createTaskHelpers(context: TaskContext) {
  function getTaskFileContent() {
    return context.getTaskFileContent();
  }

  function refreshTaskNotification(): void {
    const content = getTaskFileContent();
    context.setTasksContent(content);
    context.notifyUserTaskInfo(content ? parseTasksForNotify(content) : []);
  }

  return { getTaskFileContent, refreshTaskNotification };
}
