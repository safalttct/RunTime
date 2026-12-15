import { Routes } from '@angular/router';
import {
  adminGuard,
  authGuard,
  guestGuard,
  memberGuard,
  rootRedirectGuard,
} from './core/auth/auth.guards';
import { AppShell } from './shared/layout/app-shell';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canActivate: [rootRedirectGuard],
    loadComponent: () => import('./pages/boot/boot').then((m) => m.BootPage),
  },
  {
    path: 'login',
    title: 'Sign in · RunTime',
    canActivate: [guestGuard],
    loadComponent: () => import('./pages/login/login').then((m) => m.LoginPage),
  },
  {
    path: 'signup',
    title: 'Create account · RunTime',
    canActivate: [guestGuard],
    loadComponent: () => import('./pages/signup/signup').then((m) => m.SignupPage),
  },
  {
    path: 'about',
    title: 'About · RunTime',
    data: { standalone: true },
    loadComponent: () => import('./pages/about/about').then((m) => m.AboutPage),
  },
  {
    path: 'extension/connect',
    title: 'Connect Extension · RunTime',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/extension-connect/extension-connect').then((m) => m.ExtensionConnectPage),
  },
  {
    path: 'app',
    canActivate: [authGuard, memberGuard],
    component: AppShell,
    data: {
      title: 'Your time',
      nav: [
        { group: 'Personal', label: 'Dashboard', path: '/app', icon: 'home', exact: true },
        { group: 'Personal', label: 'Reports', path: '/app/reports', icon: 'reports' },
        { group: 'Personal', label: 'Projects', path: '/app/projects', icon: 'projects' },
        { group: 'Connect', label: 'Devices', path: '/app/devices', icon: 'devices' },
        { group: 'Connect', label: 'Plugins', path: '/app/setup', icon: 'download' },
        { group: 'Connect', label: 'About', path: '/app/about', icon: 'info' },
      ],
    },
    children: [
      {
        path: '',
        title: 'Dashboard · RunTime',
        loadComponent: () =>
          import('./pages/member/member-home').then((m) => m.MemberHomePage),
      },
      {
        path: 'projects',
        title: 'Projects · RunTime',
        loadComponent: () =>
          import('./pages/member/projects').then((m) => m.MemberProjectsPage),
      },
      {
        path: 'devices',
        title: 'Devices · RunTime',
        loadComponent: () => import('./pages/devices/devices').then((m) => m.DevicesPage),
      },
      {
        path: 'setup',
        title: 'Plugins · RunTime',
        loadComponent: () => import('./pages/setup/setup').then((m) => m.SetupPage),
      },
      {
        path: 'about',
        title: 'About · RunTime',
        loadComponent: () => import('./pages/about/about').then((m) => m.AboutPage),
      },
      {
        path: 'reports',
        title: 'Reports · RunTime',
        loadComponent: () =>
          import('./pages/reports/member-reports').then((m) => m.MemberReportsPage),
      },
      {
        path: 'profile',
        title: 'Profile · RunTime',
        loadComponent: () => import('./pages/profile/profile').then((m) => m.ProfilePage),
      },
    ],
  },
  {
    path: 'admin',
    canActivate: [authGuard, adminGuard],
    component: AppShell,
    data: {
      title: 'Team dashboard',
      nav: [
        { group: 'Team', label: 'Team dashboard', path: '/admin', icon: 'team', exact: true },
        { group: 'Team', label: 'Team members', path: '/admin/members', icon: 'user' },
        { group: 'Team', label: 'Reports', path: '/admin/reports', icon: 'reports' },
        { group: 'Team', label: 'Projects in use', path: '/admin/projects', icon: 'projects' },
        { group: 'Manage', label: 'Devices', path: '/admin/devices', icon: 'devices' },
        { group: 'Manage', label: 'Settings', path: '/admin/settings', icon: 'settings' },
        { group: 'Manage', label: 'Plugins', path: '/admin/setup', icon: 'download' },
        { group: 'Manage', label: 'About', path: '/admin/about', icon: 'info' },
      ],
    },
    children: [
      {
        path: '',
        title: 'Team Dashboard · RunTime',
        loadComponent: () =>
          import('./pages/admin/admin-home').then((m) => m.AdminHomePage),
      },
      {
        path: 'members',
        title: 'Team Members · RunTime',
        loadComponent: () =>
          import('./pages/admin/members').then((m) => m.AdminMembersPage),
      },
      {
        path: 'members/:userId',
        title: 'Member · RunTime',
        loadComponent: () =>
          import('./pages/admin/member-detail').then((m) => m.AdminMemberDetailPage),
      },
      {
        path: 'projects',
        title: 'Projects · RunTime',
        loadComponent: () =>
          import('./pages/admin/projects').then((m) => m.AdminProjectsPage),
      },
      {
        path: 'devices',
        title: 'Team Devices · RunTime',
        loadComponent: () =>
          import('./pages/admin/devices').then((m) => m.AdminDevicesPage),
      },
      {
        path: 'settings',
        title: 'Team Settings · RunTime',
        loadComponent: () =>
          import('./pages/admin/settings').then((m) => m.AdminSettingsPage),
      },
      {
        path: 'setup',
        title: 'Plugins · RunTime',
        loadComponent: () => import('./pages/setup/setup').then((m) => m.SetupPage),
      },
      {
        path: 'about',
        title: 'About · RunTime',
        loadComponent: () => import('./pages/about/about').then((m) => m.AboutPage),
      },
      {
        path: 'reports',
        title: 'Team Reports · RunTime',
        loadComponent: () =>
          import('./pages/reports/admin-reports').then((m) => m.AdminReportsPage),
      },
      {
        path: 'profile',
        title: 'Profile · RunTime',
        loadComponent: () => import('./pages/profile/profile').then((m) => m.ProfilePage),
      },
    ],
  },
  // Legacy path — authGuard runs on /app after redirect.
  {
    path: 'dashboard',
    redirectTo: 'app',
  },
  {
    path: 'config-error',
    title: 'Configuration Required · RunTime',
    loadComponent: () =>
      import('./pages/config-error/config-error').then((m) => m.ConfigErrorPage),
  },
  {
    path: '**',
    canActivate: [rootRedirectGuard],
    loadComponent: () => import('./pages/boot/boot').then((m) => m.BootPage),
  },
];
