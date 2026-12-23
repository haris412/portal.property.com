import { ErrorHandler, Injectable, inject } from '@angular/core';

import { ClientLogService } from '../services/client-log.service';
import { NotificationService } from '../services/notification.service';

@Injectable()
export class GlobalErrorHandler implements ErrorHandler {
  private readonly clientLog = inject(ClientLogService);
  private readonly notifications = inject(NotificationService);
  private lastToastAt = 0;

  handleError(error: unknown): void {
    const err = error instanceof Error ? error : new Error(String(error));
    console.error(err);

    this.clientLog.log({
      message: err.message || 'Unhandled client error',
      stack: err.stack ?? null,
      name: err.name,
    });

    const now = Date.now();
    if (now - this.lastToastAt > 4000) {
      this.lastToastAt = now;
      try {
        this.notifications.error('Something went wrong. You can keep using the app.');
      } catch {
        /* ignore toast failures during bootstrap */
      }
    }
  }
}
