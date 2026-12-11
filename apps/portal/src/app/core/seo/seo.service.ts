import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

const SITE = 'https://myruntime.vercel.app';
const SITE_NAME = 'RunTime';
const DEFAULT_TITLE = 'RunTime — Automatic Time Tracking for Developers';
const DEFAULT_DESCRIPTION =
  'RunTime automatically tracks coding time in VS Code, Cursor, Antigravity, Visual Studio, and Android Studio, and Google Meet time in Chrome, grouped by project. Reports use Asia/Kolkata (India).';
const OG_IMAGE = `${SITE}/brand/social/og-dark.png`;

interface PublicPage {
  title: string;
  description: string;
  /** Extra JSON-LD nodes for this URL. */
  jsonLd?: Record<string, unknown>[];
}

const PUBLIC_PAGES: Record<string, PublicPage> = {
  '/': {
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
  },
  '/about': {
    title: 'About RunTime',
    description:
      'RunTime is automatic time tracking for developers, built by Safal Naushad in India. IDE and Chrome plugins stream coding and Google Meet time into one portal.',
    jsonLd: [
      {
        '@type': 'AboutPage',
        name: 'About RunTime',
        url: `${SITE}/about`,
        description:
          'How RunTime tracks coding and Google Meet time, and who built it.',
        isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: SITE },
      },
      {
        '@type': 'Person',
        name: 'Safal Naushad',
        url: 'https://github.com/SafalNaushad',
        jobTitle: 'Creator and maintainer of RunTime',
        sameAs: ['https://github.com/SafalNaushad'],
        address: {
          '@type': 'PostalAddress',
          addressCountry: 'IN',
        },
      },
    ],
  },
  '/login': {
    title: 'Sign in · RunTime',
    description: 'Sign in to RunTime to see coding time, Google Meet time, and project reports.',
  },
  '/signup': {
    title: 'Create account · RunTime',
    description: 'Create a RunTime account to track coding and meeting time by project.',
  },
};

/**
 * Keeps titles, descriptions, canonical URLs, robots, Open Graph, and JSON-LD
 * in sync with the route. Signed-in app pages stay out of search indexes.
 */
@Injectable({ providedIn: 'root' })
export class SeoService {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);

  constructor() {
    this.apply(this.router.url);
    this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe((event) => this.apply(event.urlAfterRedirects));
  }

  private apply(rawUrl: string): void {
    const path = rawUrl.split('?')[0].split('#')[0].replace(/\/$/, '') || '/';
    const page = PUBLIC_PAGES[path];
    const indexable = page !== undefined;
    const pageTitle = page?.title ?? this.title.getTitle();
    const description = page?.description ?? DEFAULT_DESCRIPTION;
    const canonical = indexable ? `${SITE}${path === '/' ? '/' : path}` : `${SITE}/`;

    if (page) {
      this.title.setTitle(pageTitle);
    }

    this.setName('description', description);
    this.setName('robots', indexable ? 'index, follow' : 'noindex, nofollow');
    this.setProperty('og:title', pageTitle);
    this.setProperty('og:description', description);
    this.setProperty('og:url', canonical);
    this.setName('twitter:title', pageTitle);
    this.setName('twitter:description', description);

    const canonicalLink = this.document.querySelector('link[rel="canonical"]');
    canonicalLink?.setAttribute('href', canonical);

    this.writeJsonLd(path, pageTitle, description, page?.jsonLd ?? []);
  }

  private setName(name: string, content: string): void {
    if (this.meta.getTag(`name="${name}"`)) {
      this.meta.updateTag({ name, content });
      return;
    }
    this.meta.addTag({ name, content });
  }

  private setProperty(property: string, content: string): void {
    if (this.meta.getTag(`property="${property}"`)) {
      this.meta.updateTag({ property, content });
      return;
    }
    this.meta.addTag({ property, content });
  }

  private writeJsonLd(
    path: string,
    pageTitle: string,
    description: string,
    extra: Record<string, unknown>[],
  ): void {
    const url = `${SITE}${path === '/' ? '/' : path}`;
    const graph: Record<string, unknown>[] = [
      {
        '@type': 'WebSite',
        name: SITE_NAME,
        url: SITE,
        description: DEFAULT_DESCRIPTION,
        inLanguage: 'en-IN',
        publisher: { '@id': `${SITE}/#organization` },
      },
      {
        '@type': 'Organization',
        '@id': `${SITE}/#organization`,
        name: SITE_NAME,
        url: SITE,
        logo: `${SITE}/brand/icons/app-dark-512.png`,
        areaServed: { '@type': 'Country', name: 'India' },
        address: { '@type': 'PostalAddress', addressCountry: 'IN' },
        founder: {
          '@type': 'Person',
          name: 'Safal Naushad',
          url: 'https://github.com/SafalNaushad',
        },
      },
      {
        '@type': 'SoftwareApplication',
        name: SITE_NAME,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web, Chrome, Windows, VS Code, Cursor, Visual Studio, Android Studio',
        url: SITE,
        image: OG_IMAGE,
        description: DEFAULT_DESCRIPTION,
        inLanguage: 'en-IN',
        featureList: [
          'Automatic coding time in VS Code, Cursor, Antigravity, Visual Studio, and Android Studio',
          'Google Meet time from the Chrome extension',
          'Project reports in Asia/Kolkata',
        ],
      },
      {
        '@type': 'WebPage',
        name: pageTitle,
        url,
        description,
        isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: SITE },
        inLanguage: 'en-IN',
      },
      ...extra,
    ];

    let script = this.document.getElementById('runtime-jsonld') as HTMLScriptElement | null;
    if (!script) {
      script = this.document.createElement('script');
      script.id = 'runtime-jsonld';
      script.type = 'application/ld+json';
      this.document.head.appendChild(script);
    }
    script.textContent = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
  }
}
