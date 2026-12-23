import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { LanguageService } from './core/services/language.service';
import { NotificationContainerComponent } from './shared/ui/notification-container/notification-container.component';
import { LoadingSpinnerComponent } from './shared/ui/loading-spinner/loading-spinner.component';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, NotificationContainerComponent, LoadingSpinnerComponent],
  templateUrl: './app.html',
  styleUrl: './app.scss'
})
export class App {
  constructor() {
    inject(LanguageService).init();
  }
}
