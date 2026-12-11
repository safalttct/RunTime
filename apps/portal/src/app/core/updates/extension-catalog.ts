import {
  ANDROID_STUDIO_PLUGIN_VERSION,
  CHROME_EXTENSION_VERSION,
  EDITOR_EXTENSION_VERSION,
  VISUAL_STUDIO_EXTENSION_VERSION,
} from '../../pages/setup/extension-versions';
import type { PublishedExtension } from './extension-update-policy';

/**
 * Latest published version per plugin. Read from the same Setup release metadata that the download
 * links use, so the notice can never disagree with what Setup offers. Portal releases do not change these values.
 */
export const PUBLISHED_EXTENSIONS: readonly PublishedExtension[] = [
  {
    target: 'visual_studio',
    name: 'RunTime for Visual Studio',
    version: VISUAL_STUDIO_EXTENSION_VERSION,
    install: 'vsix',
  },
  {
    target: 'android_studio',
    name: 'RunTime for Android Studio',
    version: ANDROID_STUDIO_PLUGIN_VERSION,
    install: 'plugin-zip',
  },
  {
    target: 'editor',
    name: 'RunTime for VS Code, Cursor & Antigravity',
    version: EDITOR_EXTENSION_VERSION,
    install: 'editor-vsix',
  },
  {
    target: 'chrome',
    name: 'RunTime Meet (Chrome, Edge, Brave, Opera, Yandex)',
    version: CHROME_EXTENSION_VERSION,
    install: 'unpacked-zip',
  },
];

/** Setup page anchor for each plugin's install guide. */
export const SETUP_GUIDE_ANCHORS: Record<PublishedExtension['target'], string> = {
  visual_studio: 'setup-visual-studio',
  android_studio: 'setup-android-studio',
  editor: 'setup-editor',
  chrome: 'setup-chrome',
};
