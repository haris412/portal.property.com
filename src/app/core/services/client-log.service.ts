import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';

import { SkipLoading } from '../interceptors/loading.interceptor';
import { SKIP_CLIENT_LOG, SKIP_ERROR_TOAST } from '../http/http-context.tokens';

export interface ClientLogPayload {
  message: string;
  stack?: string | null;
  url?: string | null;
  path?: string | null;
  method?: string | null;
  statusCode?: number | null;
  requestId?: string | null;
  route?: string | null;
  name?: string | null;
  extra?: Record<string, unknown> | null;
}

@Injectable({ providedIn: 'root' })
export class ClientLogService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private lastSentAt = 0;
  private lastMessage = '';

  log(payload: ClientLogPayload): void {
    const message = (payload.message || 'Unknown client error').slice(0, 4000);
    const now = Date.now();
    if (message === this.lastMessage && now - this.lastSentAt < 2000) return;
    this.lastMessage = message;
    this.lastSentAt = now;

    const body = {
      source: 'portal',
      message,
      stack: payload.stack?.slice(0, 16000) ?? null,
      url: payload.url ?? (typeof location !== 'undefined' ? location.href : null),
      path: payload.path ?? null,
      method: payload.method ?? null,
      statusCode: payload.statusCode ?? null,
      requestId: payload.requestId ?? null,
      route: payload.route ?? this.router.url,
      name: payload.name ?? null,
      extra: payload.extra ?? null,
    };

    this.http
      .post('/client-logs', body, {
        context: new HttpContext()
          .set(SKIP_CLIENT_LOG, true)
          .set(SKIP_ERROR_TOAST, true)
          .set(SkipLoading, true),
      })
      .subscribe({ error: () => undefined });
  }
}
