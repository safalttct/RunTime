import {
  LucideActivity,
  LucideCalendarDays,
  LucideCloudUpload,
  LucideCode,
  LucideFileDown,
  LucideFolderGit2,
  LucideGitBranch,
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
  readonly icon: LucideIcon;
}

/**
 * Add a feature here when it ships. The About page renders this list,
 * so the chip row updates without a second edit on the page.
 */
export const PRODUCT_FEATURES: readonly ProductFeature[] = [
  { id: 'privacy', label: 'No screenshots or keystrokes', icon: LucideShieldCheck },
  { id: 'project-mapping', label: 'Automatic project mapping', icon: LucideGitBranch },
  { id: 'exports', label: 'Excel & PDF exports', icon: LucideFileDown },
  { id: 'meet', label: 'Meet and Zoom calls', icon: LucideVideo },
  { id: 'heartbeats', label: 'IDE heartbeats', icon: LucideActivity },
  { id: 'whatsapp', label: 'Weekly WhatsApp summary', icon: LucideMessageCircle },
  { id: 'manual', label: 'Manual time entries', icon: LucideTimer },
  { id: 'team', label: 'Team dashboards', icon: LucideUsersRound },
  { id: 'languages', label: 'Language breakdown', icon: LucideCode },
  { id: 'weekend', label: 'Weekend support', icon: LucideCalendarDays },
  { id: 'github', label: 'GitHub project import', icon: LucideFolderGit2 },
  { id: 'offline', label: 'Syncs after offline work', icon: LucideCloudUpload },
];
