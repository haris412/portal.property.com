import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { TimeoutError, catchError, throwError } from 'rxjs';

import { apiErrorSummary } from '../http/parse-http-api-error';
import { SKIP_CLIENT_LOG, SKIP_ERROR_TOAST } from '../http/http-context.tokens';
import { ClientLogService } from '../services/client-log.service';
import { NotificationService } from '../services/notification.service';

function shouldToast(error: unknown): boolean {
  if (error instanceof TimeoutError) return true;
  if (!(error instanceof HttpErrorResponse)) return true;
  if (error.status === 401) return false;
  if (error.status === 400 || error.status === 404 || error.status === 422) return false;
  return true;
}

function toastMessage(error: unknown): string {
  if (error instanceof TimeoutError) return 'The request timed out. Please try again.';
  if (error instanceof HttpErrorResponse && error.status === 0) {
    return 'Unable to reach the server. Please check your connection.';
  }
  return apiErrorSummary(error);
}

export const errorInterceptor: HttpInterceptorFn = (req, next) => {
  const clientLog = inject(ClientLogService);
  const notifications = inject(NotificationService);

  return next(req).pipe(
    catchError((error: unknown) => {
      const skipLog = req.context.get(SKIP_CLIENT_LOG);
      const skipToast = req.context.get(SKIP_ERROR_TOAST);
      const httpError = error instanceof HttpErrorResponse ? error : null;
      const statusCode = httpError?.status ?? (error instanceof TimeoutError ? 0 : null);
      const requestId = httpError?.headers?.get('X-Request-Id') ?? null;

      const thirdPartyNetworkError =
        statusCode === 0 &&
        !req.url.includes('/api/') &&
        !req.url.startsWith('/') &&
        !req.url.includes('localhost:3000') &&
        !req.url.includes('property.api');

      if (!skipLog && !thirdPartyNetworkError) {
        clientLog.log({
          message: toastMessage(error),
          stack: error instanceof Error ? error.stack ?? null : null,
          url: req.urlWithParams,
          path: req.url,
          method: req.method,
          statusCode,
          requestId,
          name: error instanceof Error ? error.name : 'HttpError',
        });
      }

      if (!skipToast && shouldToast(error)) {
        try {
          notifications.error(toastMessage(error));
        } catch {
          /* ignore */
        }
      }

      return throwError(() => error);
    }),
  );
};
