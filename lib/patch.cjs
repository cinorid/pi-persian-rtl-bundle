'use strict';

/**
 * Deterministic, idempotent patcher for Pi's runtime bundle.
 *
 * Every mutation is expressed as an exact string swap with a matching exact
 * reverse swap, so `apply` is idempotent and `restore` never needs to guess.
 * If an anchor is missing or ambiguous we refuse to write anything.
 */

const fs = require('node:fs');
const { dirname, join } = require('node:path');

const {
  PERSIAN_BIDI_HELPERS,
  PERSIAN_BIDI_PATCH_START_PREFIX,
  PERSIAN_BIDI_PATCH_END,
} = require('./bidi-source.cjs');
const { BUNDLE_EDITS } = require('./bundle-anchors.cjs');
const { findTargets } = require('./bundle-locate.cjs');

const BACKUP_SUFFIX = '.pi-persian-rtl-bundle.bak';

/** Upstream pi-persian-rtl markers, stripped when we take over the legacy path. */
const FOREIGN_PATCH_START = '// PI_PERSIAN_RTL_PATCH_START';
const FOREIGN_PATCH_END = '// PI_PERSIAN_RTL_PATCH_END';

// ---------------------------------------------------------------------------
// Bundle anchors
//
// The anchor vocabulary - one variant list per patched call site - lives in
// bundle-anchors.cjs so the locator can recognise a chunk by the same strings
// this patcher rewrites.
// ---------------------------------------------------------------------------

/**
 * Apply (or reverse) one patch edit against whichever anchor variant the
 * source contains.
 *
 * `direction` is 'patch' or 'unpatch'. Patching requires exactly one variant
 * present exactly once; unpatching tolerates absence so a partially patched
 * file still restores.
 */
function applyBundleEdit(source, edit, direction) {
  const fromKey = direction === 'patch' ? 'original' : 'patched';
  const toKey = direction === 'patch' ? 'patched' : 'original';

  let needle;
  let replacement;
  for (const pair of edit.pairs) {
    const count = countOccurrences(source, pair[fromKey]);
    if (count === 0) continue;
    if (count > 1)
      throw new Error(`${edit.label}: expected exactly 1 anchor, found ${count}`);
    if (needle !== undefined)
      throw new Error(`${edit.label}: more than one anchor variant matched`);
    needle = pair[fromKey];
    replacement = pair[toKey];
  }

  if (needle === undefined) {
    if (direction === 'unpatch') return source;
    throw new Error(`${edit.label}: expected exactly 1 anchor, found 0`);
  }
  return source.replace(needle, replacement);
}

/** Whether this edit has been applied to `source`, in any variant. */
function bundleEditApplied(source, edit) {
  return edit.pairs.some((pair) => source.includes(pair.patched));
}

// ---------------------------------------------------------------------------
// Legacy (unbundled, Pi < 1.0) anchors
// ---------------------------------------------------------------------------

const LEGACY_UTILS_MARKER = '/**\n * Extract ANSI escape sequences from a string at the given position.\n */';

const LEGACY_IMPORT_ORIGINAL = 'import { extractSegments, normalizeTerminalOutput, sliceByColumn, sliceWithWidth, visibleWidth } from "./utils.js";';
const LEGACY_IMPORT_PATCHED = 'import { applyBidiTerminalOutput, extractSegments, normalizeTerminalOutput, piFaCaretColumn, sliceByColumn, sliceWithWidth, visibleWidth } from "./utils.js";';

const LEGACY_CALL_ORIGINAL = 'lines[i] = normalizeTerminalOutput(line) + reset;';
const LEGACY_CALL_PATCHED = 'lines[i] = applyBidiTerminalOutput(line, this.terminal.columns) + reset;';

const LEGACY_CURSOR_ORIGINAL = 'return { row, col };';
const LEGACY_CURSOR_PATCHED = 'return { row, col: piFaCaretColumn(beforeMarker, lines[row], this.terminal.columns) };';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function countOccurrences(source, needle) {
  if (needle.length === 0) return 0;
  let count = 0;
  let index = source.indexOf(needle);
  while (index !== -1) {
    count++;
    index = source.indexOf(needle, index + needle.length);
  }
  return count;
}

function replaceExactlyOnce(source, needle, replacement, label) {
  const count = countOccurrences(source, needle);
  if (count !== 1)
    throw new Error(`${label}: expected exactly 1 anchor, found ${count}`);
  return source.replace(needle, replacement);
}

function replaceIfPresent(source, needle, replacement) {
  const count = countOccurrences(source, needle);
  if (count === 0) return source;
  if (count > 1)
    throw new Error(`reverse anchor is ambiguous (${count} matches)`);
  return source.replace(needle, replacement);
}

/** Remove a marker-delimited block, including its trailing newline. */
function stripMarkedBlock(source, startMarker, endMarker) {
  let next = source;
  for (;;) {
    const start = next.indexOf(startMarker);
    if (start === -1) return next;
    const end = next.indexOf(endMarker, start);
    if (end === -1)
      throw new Error(`unterminated patch block (${startMarker} without ${endMarker})`);
    let after = end + endMarker.length;
    if (next.startsWith('\r\n', after)) after += 2;
    else if (next.startsWith('\n', after)) after += 1;
    next = next.slice(0, start) + next.slice(after);
  }
}

function hasOurMarkers(source) {
  return source.includes(PERSIAN_BIDI_PATCH_START_PREFIX);
}

/**
 * Refuse to write a file that would end up with two helper blocks.
 *
 * This is not theoretical: pi-persian-rtl-bundle 1.0.1 matched its patch
 * markers on the FULL versioned string, so when it ran against a bundle that
 * already carried a newer block it could not strip it, appended a second copy
 * of the helpers, and Pi died at startup with
 * "Identifier 'PI_FA_SEGMENTER' has already been declared".
 */
function assertSingleHelperBlock(source, label) {
  const count = countOccurrences(source, PERSIAN_BIDI_PATCH_START_PREFIX);
  if (count !== 1)
    throw new Error(`${label}: refusing to write, expected exactly 1 helper block but found ${count}`);
}

function backupFile(file) {
  const backup = file + BACKUP_SUFFIX;
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  return backup;
}

function writeAtomic(file, source) {
  const temporary = `${file}.pi-rtl-bundle.tmp-${process.pid}`;
  fs.writeFileSync(temporary, source, 'utf8');
  fs.renameSync(temporary, file);
}

// ---------------------------------------------------------------------------
// Bundle patching
// ---------------------------------------------------------------------------

/** Exportable variant of the helper block, for the ESM legacy layout. */
function legacyHelperBlock() {
  return PERSIAN_BIDI_HELPERS
    .replace('function applyBidiTerminalOutput(', 'export function applyBidiTerminalOutput(')
    .replace('function piFaCaretColumn(', 'export function piFaCaretColumn(');
}

function patchBundleSource(source) {
  // Always start from a clean, unpatched base so re-applying is a no-op.
  let next = unpatchBundleSource(source);

  for (const edit of BUNDLE_EDITS)
    next = applyBundleEdit(next, edit, 'patch');

  // Append at module scope, never inside the class body.
  // Function declarations hoist, so the helpers are reachable from the class
  // methods; the const initializers run at the end of module evaluation, which
  // is always before any render call.
  const separator = next.endsWith('\n') ? '' : '\n';
  const patched = next + separator + PERSIAN_BIDI_HELPERS + '\n';
  assertSingleHelperBlock(patched, 'bundle patch');
  return patched;
}

function unpatchBundleSource(source) {
  let next = stripMarkedBlock(source, PERSIAN_BIDI_PATCH_START_PREFIX, PERSIAN_BIDI_PATCH_END);
  for (const edit of BUNDLE_EDITS)
    next = applyBundleEdit(next, edit, 'unpatch');
  return next;
}

function patchBundleFile(file) {
  const original = fs.readFileSync(file, 'utf8');
  const patched = patchBundleSource(original);
  if (patched === original)
    return { file, kind: 'bundle', changed: false, alreadyPatched: true };
  backupFile(file);
  writeAtomic(file, patched);
  return { file, kind: 'bundle', changed: true, alreadyPatched: false };
}

function restoreBundleFile(file, options = {}) {
  if (!fs.existsSync(file))
    return { file, kind: 'bundle', restored: false, reason: 'missing' };
  const original = fs.readFileSync(file, 'utf8');
  const restored = unpatchBundleSource(original);
  if (restored !== original) {
    writeAtomic(file, restored);
    return { file, kind: 'bundle', restored: true, method: 'in-place' };
  }
  const backup = file + BACKUP_SUFFIX;
  if (options.force && fs.existsSync(backup)) {
    fs.copyFileSync(backup, file);
    return { file, kind: 'bundle', restored: true, method: 'backup' };
  }
  return { file, kind: 'bundle', restored: false, reason: 'not patched' };
}

// ---------------------------------------------------------------------------
// Legacy (unbundled) patching
// ---------------------------------------------------------------------------

function patchLegacyDir(dir) {
  const utils = join(dir, 'utils.js');
  const tui = join(dir, 'tui.js');
  const results = { dir, kind: 'legacy', changed: false, files: [] };

  for (const file of [utils, tui]) {
    if (!fs.existsSync(file))
      throw new Error(`legacy target missing ${file}`);
  }

  // utils.js: strip any foreign patch, then insert our exported helpers.
  const utilsOriginal = fs.readFileSync(utils, 'utf8');
  let utilsNext = stripMarkedBlock(utilsOriginal, FOREIGN_PATCH_START, FOREIGN_PATCH_END);
  utilsNext = stripMarkedBlock(utilsNext, PERSIAN_BIDI_PATCH_START_PREFIX, PERSIAN_BIDI_PATCH_END);
  const utilsInsertAt = utilsNext.indexOf(LEGACY_UTILS_MARKER);
  if (utilsInsertAt === -1)
    throw new Error('legacy utils.js insertion marker not found');
  utilsNext = utilsNext.slice(0, utilsInsertAt) + legacyHelperBlock() + '\n' + utilsNext.slice(utilsInsertAt);
  assertSingleHelperBlock(utilsNext, 'legacy utils.js patch');

  // tui.js: import + call site + caret.
  const tuiOriginal = fs.readFileSync(tui, 'utf8');
  let tuiNext = replaceIfPresent(tuiOriginal, LEGACY_IMPORT_PATCHED, LEGACY_IMPORT_ORIGINAL);
  tuiNext = replaceIfPresent(tuiNext, LEGACY_CALL_PATCHED, LEGACY_CALL_ORIGINAL);
  tuiNext = replaceIfPresent(tuiNext, LEGACY_CURSOR_PATCHED, LEGACY_CURSOR_ORIGINAL);
  tuiNext = replaceExactlyOnce(tuiNext, LEGACY_IMPORT_ORIGINAL, LEGACY_IMPORT_PATCHED, 'legacy tui.js import');
  tuiNext = replaceExactlyOnce(tuiNext, LEGACY_CALL_ORIGINAL, LEGACY_CALL_PATCHED, 'legacy tui.js call site');
  tuiNext = replaceExactlyOnce(tuiNext, LEGACY_CURSOR_ORIGINAL, LEGACY_CURSOR_PATCHED, 'legacy tui.js caret');

  for (const [file, before, after] of [[utils, utilsOriginal, utilsNext], [tui, tuiOriginal, tuiNext]]) {
    if (before === after) {
      results.files.push({ file, changed: false });
      continue;
    }
    backupFile(file);
    writeAtomic(file, after);
    results.changed = true;
    results.files.push({ file, changed: true });
  }

  return results;
}

function restoreLegacyDir(dir, options = {}) {
  const results = { dir, kind: 'legacy', restored: false, files: [] };
  for (const file of [join(dir, 'utils.js'), join(dir, 'tui.js')]) {
    if (!fs.existsSync(file)) continue;
    const original = fs.readFileSync(file, 'utf8');
    let next = stripMarkedBlock(original, PERSIAN_BIDI_PATCH_START_PREFIX, PERSIAN_BIDI_PATCH_END);
    next = replaceIfPresent(next, LEGACY_IMPORT_PATCHED, LEGACY_IMPORT_ORIGINAL);
    next = replaceIfPresent(next, LEGACY_CALL_PATCHED, LEGACY_CALL_ORIGINAL);
    next = replaceIfPresent(next, LEGACY_CURSOR_PATCHED, LEGACY_CURSOR_ORIGINAL);
    if (next !== original) {
      writeAtomic(file, next);
      results.restored = true;
      results.files.push({ file, restored: true });
      continue;
    }
    const backup = file + BACKUP_SUFFIX;
    if (options.force && fs.existsSync(backup)) {
      fs.copyFileSync(backup, file);
      results.restored = true;
      results.files.push({ file, restored: true, method: 'backup' });
      continue;
    }
    results.files.push({ file, restored: false });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function applyAll(options = {}) {
  const targets = findTargets();
  const results = [];

  for (const target of targets.bundle) {
    try {
      results.push(patchBundleFile(target.file));
    } catch (error) {
      results.push({ file: target.file, kind: 'bundle', changed: false, error: error.message });
    }
  }

  // Only touch the legacy layout when no runtime bundle exists; otherwise it
  // is dead weight and risks conflicting with upstream pi-persian-rtl.
  if (targets.bundle.length === 0 && options.includeLegacy !== false) {
    for (const target of targets.legacy) {
      try {
        results.push(patchLegacyDir(target.file));
      } catch (error) {
        results.push({ dir: target.file, kind: 'legacy', changed: false, error: error.message });
      }
    }
  }

  return { targets, results, patched: results.some((r) => r.changed), errors: results.filter((r) => r.error) };
}

function checkAll() {
  const targets = findTargets();
  const bundle = targets.bundle.map((target) => {
    const source = fs.readFileSync(target.file, 'utf8');
    const applied = Object.fromEntries(
      BUNDLE_EDITS.map((edit) => [edit.id, bundleEditApplied(source, edit)]),
    );
    return {
      file: target.file,
      kind: 'bundle',
      helpersInjected: source.includes(PERSIAN_BIDI_PATCH_START_PREFIX),
      callSitePatched: applied.callSite,
      caretPatched: applied.caret,
      selectionPatched: applied.selection,
      patched: source.includes(PERSIAN_BIDI_PATCH_START_PREFIX)
        && BUNDLE_EDITS.every((edit) => applied[edit.id]),
      backup: fs.existsSync(target.file + BACKUP_SUFFIX),
    };
  });

  const legacy = targets.legacy.map((target) => {
    const utils = join(target.file, 'utils.js');
    const tui = join(target.file, 'tui.js');
    const utilsSource = fs.existsSync(utils) ? fs.readFileSync(utils, 'utf8') : '';
    const tuiSource = fs.existsSync(tui) ? fs.readFileSync(tui, 'utf8') : '';
    return {
      file: target.file,
      kind: 'legacy',
      patched: utilsSource.includes(PERSIAN_BIDI_PATCH_START_PREFIX) && tuiSource.includes(LEGACY_CALL_PATCHED),
      foreignPatch: utilsSource.includes(FOREIGN_PATCH_START),
    };
  });

  return {
    bundle,
    legacy,
    // What Pi will actually run.
    live: targets.bundle.length > 0 ? bundle : legacy,
    livePatched: targets.bundle.length > 0
      ? bundle.some((entry) => entry.patched)
      : legacy.some((entry) => entry.patched),
  };
}

function restoreAll(options = {}) {
  const targets = findTargets();
  const results = [];
  for (const target of targets.bundle)
    results.push(restoreBundleFile(target.file, options));
  for (const target of targets.legacy)
    results.push(restoreLegacyDir(target.file, options));
  return { targets, results, restored: results.some((r) => r.restored) };
}

module.exports = {
  BACKUP_SUFFIX,
  BUNDLE_EDITS,
  LEGACY_CALL_ORIGINAL,
  LEGACY_UTILS_MARKER,
  applyAll,
  applyBundleEdit,
  assertSingleHelperBlock,
  bundleEditApplied,
  checkAll,
  findTargets,
  legacyHelperBlock,
  patchBundleFile,
  patchBundleSource,
  patchLegacyDir,
  restoreAll,
  restoreBundleFile,
  restoreLegacyDir,
  unpatchBundleSource,
};
