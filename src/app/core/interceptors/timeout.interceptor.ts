import { HttpInterceptorFn } from '@angular/common/http';
import { timeout } from 'rxjs';

import { REQUEST_TIMEOUT_MS } from '../http/http-context.tokens';

function timeoutForRequest(url: string, method: string, configured: number): number {
  if (method.toUpperCase() === 'PUT' && /amazonaws\.com|s3[.-]/i.test(url)) {
    return Math.max(configured, 120000);
  }
  return configured;
}

export const timeoutInterceptor: HttpInterceptorFn = (req, next) => {
  const configured = req.context.get(REQUEST_TIMEOUT_MS);
  if (!configured || configured <= 0) return next(req);
  return next(req).pipe(timeout({ first: timeoutForRequest(req.url, req.method, configured) }));
};
