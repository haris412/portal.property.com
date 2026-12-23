import {
  ApplicationConfig,
  APP_INITIALIZER,
  ErrorHandler,
  importProvidersFrom,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withComponentInputBinding, withNavigationErrorHandler, withViewTransitions } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { MatDialogModule } from '@angular/material/dialog';
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community';
import { TranslateLoader, TranslateModule } from '@ngx-translate/core';
import { TRANSLATE_HTTP_LOADER_CONFIG, TranslateHttpLoader } from '@ngx-translate/http-loader';

import { routes } from './app.routes';
import { authInterceptor } from './core/interceptors/auth.interceptor';
import { AuthService } from './core/services/auth.service';
import { AdminAuthService } from './core/services/admin-auth.service';
import { environment } from '../environments/environment';
import { loadingInterceptor } from './core/interceptors/loading.interceptor';
import { urlInterceptor } from './core/interceptors/url.interceptor';
import { timeoutInterceptor } from './core/interceptors/timeout.interceptor';
import { errorInterceptor } from './core/interceptors/error.interceptor';
import { GlobalErrorHandler } from './core/handlers/global-error.handler';
import { navigationErrorHandler } from './core/handlers/navigation-error.handler';
import { initializeFirebaseApp } from './core/firebase/firebase-initializer';

ModuleRegistry.registerModules([AllCommunityModule]);

export function restoreSessionFactory(auth: AuthService, adminAuth: AdminAuthService) {
  return () => Promise.all([auth.tryRestoreSession(), adminAuth.tryRestoreSession()]);
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideAnimationsAsync(),
    importProvidersFrom(MatDialogModule),
    {
      provide: TRANSLATE_HTTP_LOADER_CONFIG,
      useValue: {
        prefix: environment.translateLoaderPrefix,
        suffix: '.json',
        /** Avoid auth interceptor / 401 refresh flow on translation GETs. */
        useHttpBackend: true,
      },
    },
    importProvidersFrom(
      TranslateModule.forRoot({
        defaultLanguage: 'en',
        loader: {
          provide: TranslateLoader,
          useClass: TranslateHttpLoader,
        },
      }),
    ),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withViewTransitions(),
      withNavigationErrorHandler(navigationErrorHandler),
    ),
    { provide: ErrorHandler, useClass: GlobalErrorHandler },
    provideHttpClient(withInterceptors([
      urlInterceptor,
      authInterceptor,
      loadingInterceptor,
      errorInterceptor,
      timeoutInterceptor,
    ])),
    {
      provide: APP_INITIALIZER,
      useFactory: restoreSessionFactory,
      deps: [AuthService, AdminAuthService],
      multi: true,
    },
    {
      provide: APP_INITIALIZER,
      useValue: initializeFirebaseApp,
      multi: true,
    },
  ],
};
