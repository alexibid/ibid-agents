import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';

const OPENABLE = /^(https:|claude:)/;

@Injectable({ providedIn: 'root' })
export class ExternalLinks {
  private readonly document = inject(DOCUMENT);

  openInTheSystemBrowser(): void {
    if (!isTauri()) {
      return;
    }
    this.document.addEventListener('click', (click) => this.#open(click), true);
  }

  #open(click: MouseEvent): void {
    const link = click.target instanceof Element ? click.target.closest('a[href]') : null;
    const url = link?.getAttribute('href') ?? '';
    if (OPENABLE.test(url)) {
      click.preventDefault();
      void invoke('open_link', { url });
    }
  }
}
