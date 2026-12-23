import { inject } from '@angular/core';
import { NavigationError, Router } from '@angular/router';

import { ClientLogService } from '../services/client-log.service';
import { NotificationService } from '../services/notification.service';

export function navigationErrorHandler(error: NavigationError): void {
  const clientLog = inject(ClientLogService);
  const notifications = inject(NotificationService);
  const router = inject(Router);
  const err = error.error instanceof Error ? error.error : new Error(String(error.error ?? 'Navigation failed'));

  clientLog.log({
    message: err.message || 'Navigation failed',
    stack: err.stack ?? null,
    name: err.name,
    route: error.url,
  });

  notifications.error('Could not open that page. Please try again.');
  const fallback = router.url.startsWith('/admin') ? '/admin/dashboard' : '/dashboard';
  void router.navigateByUrl(fallback);
}
