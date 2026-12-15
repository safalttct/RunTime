import { DOCUMENT } from '@angular/common';
import { AfterViewInit, Directive, ElementRef, OnDestroy, inject } from '@angular/core';

/**
 * Reveals an element with a subtle upward fade when it enters the viewport.
 * Elements already in view on mount or under `prefers-reduced-motion` stay immediately visible.
 */
@Directive({
  selector: '[appScrollReveal]',
  host: { class: 'scroll-reveal' },
})
export class ScrollRevealDirective implements AfterViewInit, OnDestroy {
  private readonly el = inject(ElementRef<HTMLElement>);
  private readonly doc = inject(DOCUMENT);
  private observer: IntersectionObserver | null = null;

  ngAfterViewInit(): void {
    const node = this.el.nativeElement;
    const win = this.doc.defaultView;

    if (
      !win ||
      typeof IntersectionObserver === 'undefined' ||
      win.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      node.classList.add('is-visible');
      return;
    }

    const rect = node.getBoundingClientRect();
    if (rect.top < win.innerHeight * 0.96) {
      node.classList.add('is-visible');
      return;
    }

    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            node.classList.add('is-visible');
            this.observer?.disconnect();
            this.observer = null;
            break;
          }
        }
      },
      { threshold: 0.06, rootMargin: '0px 0px -24px 0px' },
    );
    this.observer.observe(node);
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
    this.observer = null;
  }
}
