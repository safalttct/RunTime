import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { safeReturnUrl } from './return-url';

async function waitForAuth(auth: AuthService): Promise<void> {
  await auth.whenReady();
}

export const configuredGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForAuth(auth);

  if (!auth.isConfigured()) {
    return router.createUrlTree(['/config-error']);
  }
  return true;
};

export const authGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForAuth(auth);

  if (!auth.isConfigured()) {
    return router.createUrlTree(['/config-error']);
  }
  if (auth.status() !== 'authenticated') {
    return router.createUrlTree(['/login'], {
      queryParams: { returnUrl: state.url },
    });
  }
  return true;
};

export const guestGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForAuth(auth);

  if (!auth.isConfigured()) {
    return router.createUrlTree(['/config-error']);
  }
  if (auth.status() === 'authenticated') {
    const returnUrl = safeReturnUrl(router.parseUrl(router.url).queryParams['returnUrl']);
    if (returnUrl) {
      return router.parseUrl(returnUrl);
    }
    const membership = auth.membership() ?? (await auth.refreshMembership());
    return router.createUrlTree([auth.homePathForRole(membership?.role)]);
  }
  return true;
};

export const rootRedirectGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForAuth(auth);

  if (!auth.isConfigured()) {
    return router.createUrlTree(['/config-error']);
  }
  if (auth.status() !== 'authenticated') {
    return router.createUrlTree(['/login']);
  }
  const membership = auth.membership() ?? (await auth.refreshMembership());
  return router.createUrlTree([auth.homePathForRole(membership?.role)]);
};

export const adminGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForAuth(auth);

  if (!auth.isConfigured()) {
    return router.createUrlTree(['/config-error']);
  }
  if (auth.status() !== 'authenticated') {
    return router.createUrlTree(['/login']);
  }
  const membership = auth.membership() ?? (await auth.refreshMembership());
  if (membership?.role !== 'admin') {
    return router.createUrlTree(['/app']);
  }
  return true;
};

export const memberGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await waitForAuth(auth);

  if (!auth.isConfigured()) {
    return router.createUrlTree(['/config-error']);
  }
  if (auth.status() !== 'authenticated') {
    return router.createUrlTree(['/login']);
  }
  const membership = auth.membership() ?? (await auth.refreshMembership());
  if (!membership) {
    return router.createUrlTree(['/login']);
  }
  // Admins may use /app for personal tracking (dashboard, projects, devices).
  return true;
};
