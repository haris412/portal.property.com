import { inject, Injectable, signal } from '@angular/core';
import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { SkipLoading } from '../interceptors/loading.interceptor';
import { Observable, finalize, map, of, shareReplay, tap } from 'rxjs';

const NOTIFICATIONS_PAGE_SIZE = 10;

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  createdAt: string | null;
  isRead: boolean;
}

export interface NotificationPage {
  notifications: AppNotification[];
  page: number;
  limit: number;
  total: number;
  pages: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getPagination(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  if (isRecord(value['pagination'])) return value['pagination'];

  for (const nested of Object.values(value)) {
    if (isRecord(nested)) {
      const pagination = getPagination(nested);
      if (pagination) return pagination;
    }
  }

  return null;
}

function readNonNegativeInteger(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function getNotificationItems(response: unknown): unknown[] {
  if (Array.isArray(response)) return response;
  if (!isRecord(response)) return [];

  for (const key of ['notifications', 'items', 'data']) {
    const value = response[key];
    if (Array.isArray(value)) return value;
    if (isRecord(value)) {
      const nested = getNotificationItems(value);
      if (nested.length > 0) return nested;
    }
  }

  return [];
}

function readText(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function normalizeNotification(value: unknown, index: number): AppNotification | null {
  if (!isRecord(value)) return null;

  const rawDate = value['createdAt'] ?? value['timestamp'] ?? value['date'];
  const parsedDate =
    typeof rawDate === 'string' || typeof rawDate === 'number' ? new Date(rawDate) : null;
  const isValidDate = parsedDate !== null && !Number.isNaN(parsedDate.getTime());
  const readValue = value['isRead'] ?? value['read'];

  return {
    id: readText(value, ['_id', 'id', 'notificationId']) ?? `notification-${index}`,
    title: readText(value, ['title', 'subject']) ?? 'Notification',
    message: readText(value, ['message', 'body', 'description', 'content']) ?? '',
    createdAt: isValidDate ? parsedDate.toISOString() : null,
    isRead: typeof readValue === 'boolean' ? readValue : value['status'] === 'read',
  };
}

function parseUnreadCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Math.max(0, Math.floor(Number(value)));
  }
  if (!isRecord(value)) return null;

  for (const key of ['unreadCount', 'unread', 'count', 'data']) {
    if (key in value) {
      const count = parseUnreadCount(value[key]);
      if (count !== null) return count;
    }
  }

  return null;
}

@Injectable({ providedIn: 'root' })
export class AppNotificationsService {
  private readonly http = inject(HttpClient);
  private readonly itemsState = signal<AppNotification[]>([]);
  private readonly unreadCountState = signal(0);
  private readonly hasLoaded = signal(false);
  private request$: Observable<NotificationPage> | null = null;
  private unreadCountRequest$: Observable<number> | null = null;

  readonly items = this.itemsState.asReadonly();
  readonly unreadCount = this.unreadCountState.asReadonly();

  private cachedPage: NotificationPage | null = null;

  load(force?: boolean): Observable<NotificationPage>;
  load(page?: number, force?: boolean): Observable<NotificationPage>;
  load(pageOrForce: number | boolean = 1, force = false): Observable<NotificationPage> {
    const page = typeof pageOrForce === 'boolean' ? (this.cachedPage?.page ?? 1) : pageOrForce;
    const shouldForce = typeof pageOrForce === 'boolean' ? pageOrForce : force;

    if (this.request$) return this.request$;
    if (this.hasLoaded() && !shouldForce && this.cachedPage?.page === page) {
      return of(this.cachedPage);
    }

    const params = new HttpParams()
      .set('page', String(page))
      .set('limit', String(NOTIFICATIONS_PAGE_SIZE));

    this.request$ = this.http.get<unknown>('/notifications', { params }).pipe(
      map((response): NotificationPage => {
        const notifications = getNotificationItems(response)
          .map((item, index) => normalizeNotification(item, index))
          .filter((item): item is AppNotification => item !== null);
        const pagination = getPagination(response);
        const limit = readNonNegativeInteger(pagination?.['limit']) || NOTIFICATIONS_PAGE_SIZE;
        const total = readNonNegativeInteger(pagination?.['total']) ?? notifications.length;
        const pages =
          readNonNegativeInteger(pagination?.['pages']) ??
          readNonNegativeInteger(pagination?.['totalPages']) ??
          Math.ceil(total / limit);

        return {
          notifications,
          page: readNonNegativeInteger(pagination?.['page']) || page,
          limit,
          total,
          pages,
        };
      }),
      tap((result) => {
        this.itemsState.set(result.notifications);
        this.cachedPage = result;
        this.hasLoaded.set(true);
      }),
      finalize(() => {
        this.request$ = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );

    return this.request$;
  }

  refreshUnreadCount(): Observable<number> {
    if (this.unreadCountRequest$) return this.unreadCountRequest$;

    this.unreadCountRequest$ = this.http.get<unknown>('/notifications/unread-count', {
      context: new HttpContext().set(SkipLoading, true),
    }).pipe(
      map((response) => parseUnreadCount(response) ?? 0),
      tap((count) => this.unreadCountState.set(count)),
      finalize(() => {
        this.unreadCountRequest$ = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );

    return this.unreadCountRequest$;
  }

  markRead(id: string): Observable<void> {
    return this.http.patch<void>(`/notifications/${encodeURIComponent(id)}/read`, {}).pipe(
      tap(() => {
        let changed = false;
        this.itemsState.update((items) =>
          items.map((item) => {
            if (item.id !== id || item.isRead) return item;
            changed = true;
            return { ...item, isRead: true };
          }),
        );
        if (changed) {
          if (this.cachedPage) {
            this.cachedPage = { ...this.cachedPage, notifications: this.itemsState() };
          }
          this.unreadCountState.update((count) => Math.max(0, count - 1));
        }
      }),
    );
  }

  markAllRead(): Observable<void> {
    return this.http.patch<void>('/notifications/read-all', {}).pipe(
      tap(() => {
        this.itemsState.update((items) => items.map((item) => ({ ...item, isRead: true })));
        if (this.cachedPage) {
          this.cachedPage = { ...this.cachedPage, notifications: this.itemsState() };
        }
        this.unreadCountState.set(0);
      }),
    );
  }
}
