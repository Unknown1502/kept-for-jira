import { view } from '@forge/bridge';
import { createRoot } from 'react-dom/client';

import { report } from './report';
import { Root } from './Root';
import { installRuntimeCapture } from './runtime-errors';
import { enableHostTheme } from './theme';
import './styles.css';

/** A host that does not answer the theme request must not hold up the first paint. */
const THEME_TIMEOUT_MS = 2500;

// Before anything else, so a failure while loading or starting is recorded, not lost.
installRuntimeCapture(window, report);

const mount = document.getElementById('root');
if (mount !== null) {
  // The host theme is enabled before React mounts so the first paint is already in the right mode.
  // Outside Forge, or if the host is slow, Kept carries on with its own light colours.
  void enableHostTheme(() => view.theme.enable(), THEME_TIMEOUT_MS, report).then(() => {
    createRoot(mount).render(<Root />);
  });
}
