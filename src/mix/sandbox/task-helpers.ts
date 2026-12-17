import type { Context } from '../context/next';
import { findTaskDocumentContent, parseTasksForNotify } from '../tasks/notify';

type TaskContext = Pick<Context, 'component' | 'setTasksContent' | 'notifyUserTaskInfo'>;

/** 任务读取和通知始终使用宿主传入的 context。 */
export function createTaskHelpers(context: TaskContext) {
  function getTaskFileContent() {
    const files = context.component?.params?.data?.files ?? [];
    const configured = (window as any).__LINGCHUANG_CONFIG__?.configDirName
      ?? (window as any)._sandbox_?.config?.configDirName;
    return findTaskDocumentContent(files, {
      configDirName: configured,
      fallbackRoot: '.agent',
    });
  }

  function refreshTaskNotification(): void {
    const content = getTaskFileContent();
    context.setTasksContent(content);
    context.notifyUserTaskInfo(content ? parseTasksForNotify(content) : []);
  }

  return { getTaskFileContent, refreshTaskNotification };
}
