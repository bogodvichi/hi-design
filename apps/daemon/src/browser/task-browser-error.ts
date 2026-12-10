import type { TaskBrowserErrorCode } from '@open-design/contracts';

export class TaskBrowserError extends Error {
  constructor(readonly code: TaskBrowserErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
  }
}
