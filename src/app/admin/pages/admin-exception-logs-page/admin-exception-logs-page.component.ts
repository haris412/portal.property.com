import { DatePipe, JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { debounceTime, distinctUntilChanged, finalize } from 'rxjs';
import type { ColDef, GridOptions } from 'ag-grid-community';

import { PageHeaderComponent, PageHeaderAction } from '../../../shared/ui/page-header/page-header';
import { InfoBannerComponent } from '../../../shared/ui/info-banner/info-banner';
import { DataGridComponent } from '../../../shared/ui/data-grid/data-grid.component';
import { apiErrorSummary } from '../../../core/http/parse-http-api-error';
import {
  ExceptionLogDetail,
  ExceptionLogListItem,
  ExceptionLogService,
} from '../../../core/services/exception-log.service';

@Component({
  selector: 'app-admin-exception-logs-page',
  standalone: true,
  imports: [
    DatePipe,
    JsonPipe,
    TranslateModule,
    ReactiveFormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    PageHeaderComponent,
    InfoBannerComponent,
    DataGridComponent,
  ],
  templateUrl: './admin-exception-logs-page.component.html',
  styleUrl: './admin-exception-logs-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminExceptionLogsPageComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly logsApi = inject(ExceptionLogService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = inject(TranslateService);

  readonly loading = signal(false);
  readonly detailLoading = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly logs = signal<ExceptionLogListItem[]>([]);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly totalPages = signal(1);
  readonly selected = signal<ExceptionLogDetail | null>(null);

  readonly headerActions: PageHeaderAction[] = [
    { id: 'refresh', label: this.translate.instant('base.refresh'), variant: 'stroked', icon: 'refresh' },
  ];

  readonly filterForm = this.fb.nonNullable.group({
    search: [''],
    source: [''],
    level: [''],
    kind: [''],
    statusCode: [''],
    from: [''],
    to: [''],
    limit: [20],
  });

  readonly defaultColDef: ColDef<ExceptionLogListItem> = {
    sortable: false,
    filter: false,
    resizable: true,
    flex: 1,
    minWidth: 110,
  };

  readonly columnDefs: ColDef<ExceptionLogListItem>[] = [
    {
      colId: 'createdAt',
      headerValueGetter: () => this.translate.instant('exceptionLogs.columns.createdAt'),
      minWidth: 170,
      valueGetter: (p) => p.data?.createdAt ?? '',
      valueFormatter: (p) => (p.value ? new Date(p.value).toLocaleString() : '—'),
    },
    {
      colId: 'level',
      headerValueGetter: () => this.translate.instant('exceptionLogs.columns.level'),
      maxWidth: 110,
      valueGetter: (p) => p.data?.level ?? '',
    },
    {
      colId: 'source',
      headerValueGetter: () => this.translate.instant('exceptionLogs.columns.source'),
      maxWidth: 130,
      valueGetter: (p) => p.data?.source ?? '',
    },
    {
      colId: 'statusCode',
      headerValueGetter: () => this.translate.instant('exceptionLogs.columns.status'),
      maxWidth: 110,
      valueGetter: (p) => p.data?.statusCode ?? '—',
    },
    {
      colId: 'kind',
      headerValueGetter: () => this.translate.instant('exceptionLogs.columns.kind'),
      maxWidth: 140,
      valueGetter: (p) => p.data?.kind ?? '',
    },
    {
      colId: 'path',
      headerValueGetter: () => this.translate.instant('exceptionLogs.columns.path'),
      flex: 1.4,
      minWidth: 180,
      valueGetter: (p) => p.data?.path ?? '—',
    },
    {
      colId: 'message',
      headerValueGetter: () => this.translate.instant('exceptionLogs.columns.message'),
      flex: 2,
      minWidth: 220,
      valueGetter: (p) => p.data?.message ?? '',
    },
  ];

  readonly gridOptions: GridOptions<ExceptionLogListItem> = {
    rowSelection: { mode: 'singleRow', checkboxes: false, enableClickSelection: true },
    onRowClicked: (event) => {
      const id = event.data?._id;
      if (id) this.openDetail(id);
    },
    getRowId: (p) => p.data._id,
  };

  ngOnInit(): void {
    this.filterForm.valueChanges
      .pipe(debounceTime(300), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.page.set(1);
        this.load();
      });
    this.load();
  }

  onHeaderAction(id: string): void {
    if (id === 'refresh') this.load();
  }

  goPrev(): void {
    if (this.page() <= 1) return;
    this.page.update((p) => p - 1);
    this.load();
  }

  goNext(): void {
    if (this.page() >= this.totalPages()) return;
    this.page.update((p) => p + 1);
    this.load();
  }

  closeDetail(): void {
    this.selected.set(null);
  }

  onRowClicked(row: ExceptionLogListItem): void {
    if (row?._id) this.openDetail(row._id);
  }

  load(): void {
    const value = this.filterForm.getRawValue();
    this.loading.set(true);
    this.loadError.set(null);

    this.logsApi
      .list({
        page: this.page(),
        limit: Number(value.limit) || 20,
        source: (value.source || '') as never,
        level: (value.level || '') as never,
        kind: (value.kind || '') as never,
        statusCode: value.statusCode ? Number(value.statusCode) : '',
        search: value.search,
        from: value.from ? new Date(value.from).toISOString() : undefined,
        to: value.to ? new Date(`${value.to}T23:59:59`).toISOString() : undefined,
      })
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          this.logs.set(result.logs);
          this.total.set(result.total);
          this.page.set(result.page);
          this.totalPages.set(result.pages);
        },
        error: (error) => {
          this.logs.set([]);
          this.loadError.set(apiErrorSummary(error) || this.translate.instant('exceptionLogs.loadError'));
        },
      });
  }

  private openDetail(id: string): void {
    this.detailLoading.set(true);
    this.logsApi
      .getById(id)
      .pipe(
        finalize(() => this.detailLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (detail) => this.selected.set(detail),
        error: (error) => {
          this.selected.set(null);
          this.loadError.set(apiErrorSummary(error) || this.translate.instant('exceptionLogs.detailError'));
        },
      });
  }
}
