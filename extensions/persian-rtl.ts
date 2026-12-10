import { applyAll } from '../lib/patch.cjs';

/**
 * Applied at pi startup.
 *
 * The patch targets the runtime bundle on disk, so it only takes effect after
 * a restart. This mirrors how the upstream pi-persian-rtl extension behaves,
 * but it patches the file Pi actually executes.
 */

/**
 * kitty reverses word order inside RTL runs on its own, which undoes any
 * in-process reorder on top of it. Warn once, because the symptom (mirrored,
 * disconnected Persian) looks like a patch bug rather than a terminal setting.
 */
function kittyHint() {
  const env = process.env;
  const isKitty = Boolean(env.KITTY_WINDOW_ID) || (env.TERM ?? '').includes('kitty');
  if (!isKitty) return;
  if (env.PI_PERSIAN_RTL_MODE) return;
  if (env.PI_PERSIAN_RTL_TERMINAL_BIDI) return;
  console.warn(
    '[pi-persian-rtl-bundle] kitty detected. kitty has no BiDi support and reorders RTL text by itself, so '
    + 'set "force_ltr yes" in kitty.conf for correct Persian, or PI_PERSIAN_RTL_MODE=off to disable this patch.',
  );
}

export default function () {
  let result;
  try {
    result = applyAll();
  } catch (error) {
    console.warn(`[pi-persian-rtl-bundle] ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  if (result.errors.length > 0) {
    const detail = result.errors
      .map((entry) => `${entry.file ?? entry.dir}: ${entry.error}`)
      .join('; ');
    console.warn(`[pi-persian-rtl-bundle] ${detail}`);
    return;
  }

  if (result.results.length === 0) {
    console.warn('[pi-persian-rtl-bundle] Could not locate the Pi runtime bundle. Run `pi-persian-rtl-bundle doctor`.');
    return;
  }

  kittyHint();

  if (result.patched)
    console.warn('[pi-persian-rtl-bundle] Persian/RTL patch applied to the runtime bundle. Restart pi to use it.');
}