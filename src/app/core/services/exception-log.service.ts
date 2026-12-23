import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

export type ExceptionLogSource = 'api' | 'public-web' | 'portal';
export type ExceptionLogLevel = 'warn' | 'error';
export type ExceptionLogKind = 'http' | 'uncaught' | 'unhandledRejection' | 'socket' | 'cron' | 'client';

export interface ExceptionLogListItem {
  _id: string;
  source: ExceptionLogSource;
  level: ExceptionLogLevel;
  kind: ExceptionLogKind;
  message: string;
  statusCode?: number | null;
  method?: string | null;
  path?: string | null;
  requestId?: string | null;
  userId?: string | null;
  createdAt: string;
}

export interface ExceptionLogDetail extends ExceptionLogListItem {
  stack?: string | null;
  userAgent?: string | null;
  ip?: string | null;
  requestBody?: unknown;
  query?: unknown;
  clientContext?: unknown;
}

export interface ListExceptionLogsQuery {
  page?: number;
  limit?: number;
  source?: ExceptionLogSource | '';
  level?: ExceptionLogLevel | '';
  kind?: ExceptionLogKind | '';
  statusCode?: number | '';
  search?: string;
  from?: string;
  to?: string;
}

export interface ListExceptionLogsResult {
  logs: ExceptionLogListItem[];
  page: number;
  limit: number;
  total: number;
  pages: number;
}

interface ListApiResponse {
  success?: boolean;
  message?: string;
  data?: {
    logs?: ExceptionLogListItem[];
    page?: number;
    limit?: number;
    total?: number;
    pages?: number;
  };
}

interface DetailApiResponse {
  success?: boolean;
  message?: string;
  data?: ExceptionLogDetail;
}

@Injectable({ providedIn: 'root' })
export class ExceptionLogService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/admin/exception-logs';

  list(query: ListExceptionLogsQuery): Observable<ListExceptionLogsResult> {
    let params = new HttpParams()
      .set('page', String(query.page ?? 1))
      .set('limit', String(query.limit ?? 20));

    if (query.source) params = params.set('source', query.source);
    if (query.level) params = params.set('level', query.level);
    if (query.kind) params = params.set('kind', query.kind);
    if (query.statusCode !== undefined && query.statusCode !== '') {
      params = params.set('statusCode', String(query.statusCode));
    }
    if (query.search?.trim()) params = params.set('search', query.search.trim());
    if (query.from) params = params.set('from', query.from);
    if (query.to) params = params.set('to', query.to);

    return this.http.get<ListApiResponse>(this.baseUrl, { params }).pipe(
      map((res) => {
        if (res.success === false) {
          throw new Error(res.message ?? 'Could not load exception logs');
        }
        const data = res.data ?? {};
        const logs = data.logs ?? [];
        const page = data.page ?? query.page ?? 1;
        const limit = data.limit ?? query.limit ?? 20;
        const total = data.total ?? logs.length;
        const pages = data.pages ?? Math.max(1, Math.ceil(total / limit) || 1);
        return { logs, page, limit, total, pages };
      }),
    );
  }

  getById(id: string): Observable<ExceptionLogDetail> {
    return this.http.get<DetailApiResponse>(`${this.baseUrl}/${encodeURIComponent(id)}`).pipe(
      map((res) => {
        if (res.success === false || !res.data) {
          throw new Error(res.message ?? 'Exception log not found');
        }
        return res.data;
      }),
    );
  }
}
