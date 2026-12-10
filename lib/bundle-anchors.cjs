'use strict';

/**
 * Exact-string anchors for the TUI chunk that Pi actually executes.
 *
 * Pi's bundler renames and reshuffles this code between releases, so every
 * anchor lives in a *variant list*. The patcher accepts whichever variant the
 * installed bundle contains, requires it to occur exactly once, and refuses to
 * write anything otherwise.
 *
 * Supporting a new Pi release means adding a pair here; `patch.cjs` and
 * `bundle-locate.cjs` derive everything else from this file. Variants are
 * documented newest-first, and every `patched` string must contain its own
 * `original` exactly once so `restore` can reverse it without guessing.
 */

/** Method signatures that identify a chunk as the TUI module. */
const BUNDLE_IDENTITY_ANCHORS = [
  'applyLineResets(lines){',
  'extractCursorPosition(lines,height){',
];

const BUNDLE_EDITS = [
  {
    id: 'callSite',
    label: 'applyLineResets call site',
    pairs: [
      {
        // Pi 1.9: the call site strips the cursor marker before calling.
        original: 'isImageLine(line)||(lines[i]=normalizeTerminalOutput(line.replaceAll(CURSOR_MARKER,""))+reset)',
        patched: 'isImageLine(line)||(lines[i]=applyBidiTerminalOutput(line.replaceAll(CURSOR_MARKER,""),this.terminal.columns)+reset)',
      },
      {
        // Pi 1.0 - 1.8.
        original: 'isImageLine(line)||(lines[i]=normalizeTerminalOutput(line)+reset)',
        patched: 'isImageLine(line)||(lines[i]=applyBidiTerminalOutput(line,this.terminal.columns)+reset)',
      },
    ],
  },
  {
    id: 'caret',
    label: 'extractCursorPosition caret',
    pairs: [
      {
        // Pi 1.9: `beforeMarker` already exists, and the marker is stripped by
        // the same comma expression that returns the position.
        original: 'col=visibleWidth(beforeMarker);return lines[row]=line.replaceAll(CURSOR_MARKER,""),{row,col}',
        patched: 'col=visibleWidth(beforeMarker);return lines[row]=line.replaceAll(CURSOR_MARKER,""),{row,col:piFaCaretColumn(beforeMarker,line.replaceAll(CURSOR_MARKER,""),this.terminal.columns)}',
      },
      {
        // Pi 1.0 - 1.8.
        original: 'CURSOR_MARKER.length),{row,col}',
        patched: 'CURSOR_MARKER.length),{row,col:piFaCaretColumn(beforeMarker,line.slice(0,markerIndex)+line.slice(markerIndex+CURSOR_MARKER.length),this.terminal.columns)}',
      },
    ],
  },
  {
    // applySelection() renders the highlight on the LOGICAL line, before
    // applyLineResets() reorders it, so the highlight must be mirrored for RTL
    // lines. The copy path (getActiveSelectionText) reads previousScreen, which
    // already holds the reordered lines, and must NOT be mirrored - hence only
    // this one call site is patched.
    id: 'selection',
    label: 'applySelection column mapping',
    pairs: [
      {
        original: 'this.getSelectionColumns(line,row,screenSelection,minColumn,maxColumn)',
        patched: 'this.getSelectionColumns(line,row,piFaMirrorSelection(line,screenSelection),minColumn,maxColumn)',
      },
    ],
  },
];

/** Every form of the call-site anchor, pristine or patched. */
const BUNDLE_CALL_ANCHORS = BUNDLE_EDITS
  .find((edit) => edit.id === 'callSite')
  .pairs.flatMap((pair) => [pair.original, pair.patched]);

/** Kept for callers that want the full anchor vocabulary. */
const BUNDLE_REQUIRED_ANCHORS = [...BUNDLE_IDENTITY_ANCHORS, ...BUNDLE_CALL_ANCHORS];

module.exports = {
  BUNDLE_CALL_ANCHORS,
  BUNDLE_EDITS,
  BUNDLE_IDENTITY_ANCHORS,
  BUNDLE_REQUIRED_ANCHORS,
};