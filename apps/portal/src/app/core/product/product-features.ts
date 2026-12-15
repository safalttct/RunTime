import {
  LucideActivity,
  LucideAppWindow,
  LucideBot,
  LucideCalendarDays,
  LucideClock,
  LucideCloudUpload,
  LucideCode,
  LucideFileDown,
  LucideFolderGit2,
  LucideGitBranch,
  LucideGlobe,
  LucideMessageCircle,
  LucideShieldCheck,
  LucideTimer,
  LucideUsersRound,
  LucideVideo,
  type LucideIcon,
} from '@lucide/angular';

/** A shipped capability shown on About → The idea. */
export interface ProductFeature {
  readonly id: string;
  readonly label: string;
  readonly icon?: LucideIcon;
  /** Brand mark drawn in currentColor when Lucide has no matching icon. */
  readonly mark?: 'github';
}

/**
 * Add a feature here when it ships. The About page renders this list,
 * so the chip row updates without a second edit on the page.
 */
export const PRODUCT_FEATURES: readonly ProductFeature[] = [
  { id: 'privacy', label: 'No screenshots or keystrokes', icon: LucideShieldCheck },
  { id: 'project-mapping', label: 'Automatic project mapping', icon: LucideGitBranch },
  { id: 'exports', label: 'Excel & PDF exports', icon: LucideFileDown },
  { id: 'meet', label: 'Meet, Zoom, and Teams calls', icon: LucideVideo },
  { id: 'browsing', label: 'Browsing activity', icon: LucideGlobe },
  { id: 'timeline', label: '24-hour timeline', icon: LucideClock },
  { id: 'heartbeats', label: 'IDE heartbeats', icon: LucideActivity },
  { id: 'git-milestones', label: 'Git commit and push milestones', mark: 'github' },
  { id: 'agent', label: 'Cursor agent time', icon: LucideBot },
  { id: 'more-editors', label: 'Visual Studio and Android Studio', icon: LucideAppWindow },
  { id: 'whatsapp', label: 'Weekly WhatsApp summary', icon: LucideMessageCircle },
  { id: 'manual', label: 'Manual time entries', icon: LucideTimer },
  { id: 'team', label: 'Team dashboards', icon: LucideUsersRound },
  { id: 'languages', label: 'Language breakdown', icon: LucideCode },
  { id: 'weekend', label: 'Weekend support', icon: LucideCalendarDays },
  { id: 'github', label: 'GitHub project import', icon: LucideFolderGit2 },
  { id: 'offline', label: 'Syncs after offline work', icon: LucideCloudUpload },
];
