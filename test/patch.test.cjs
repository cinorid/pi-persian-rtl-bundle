'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const {
  applyBundleEdit,
  bundleEditApplied,
  legacyHelperBlock,
  patchBundleSource,
  unpatchBundleSource,
  LEGACY_CALL_ORIGINAL,
  LEGACY_UTILS_MARKER,
} = require('../lib/patch.cjs');
const { BUNDLE_EDITS } = require('../lib/bundle-anchors.cjs');
const {
  findTargets,
  isTuiChunk,
  BUNDLE_IDENTITY_ANCHORS,
  compareVersions,
  managedInstallRoots,
  resolvePackageRoot,
} = require('../lib/bundle-locate.cjs');
const { PERSIAN_BIDI_PATCH_START } = require('../lib/bidi-source.cjs');

const targets = findTargets();
const bundleFile = targets.bundle[0]?.file;

function readBundle() {
  return fs.readFileSync(bundleFile, 'utf8');
}

/**
 * Always return the UNPATCHED source, whether or not the live bundle is
 * currently patched. Tests must not depend on the machine's patch state.
 */
function readPristine() {
  return unpatchBundleSource(readBundle());
}

test('resolvePackageRoot walks up when an exports map blocks ./package.json', () => {
  const { createRequire } = require('node:module');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-rtl-exports-'));
  try {
    const pkgDir = path.join(dir, 'node_modules', 'fake-exports-pkg');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({
        name: 'fake-exports-pkg',
        version: '1.0.0',
        type: 'module',
        exports: { '.': './index.js' },
      }),
    );
    fs.writeFileSync(path.join(pkgDir, 'index.js'), 'export default 1;\n');

    const fakeRequire = createRequire(path.join(dir, 'probe.cjs'));

    // The naive approach is blocked by the exports map...
    assert.throws(() => fakeRequire.resolve('fake-exports-pkg/package.json'));

    // ...and the walk-up still finds the root.
    const root = resolvePackageRoot('fake-exports-pkg', fakeRequire);
    assert.ok(root, 'expected resolvePackageRoot to walk up to the package root');
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name,
      'fake-exports-pkg',
    );
  }
  finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolvePackageRoot resolves the real Pi root when locally installed', { skip: !bundleFile && 'no runtime bundle on this machine' }, () => {
  const root = resolvePackageRoot('@earendil-works/pi-coding-agent');
  // Pi may be installed globally, in which case it is not resolvable from this
  // checkout at all - that is what the fallback search roots are for.
  if (!root) return;
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name, '@earendil-works/pi-coding-agent');
  assert.ok(fs.existsSync(path.join(root, 'dist', 'bundle', 'chunks')));
});

test('managed-install discovery finds releases outside every node_modules tree', () => {
  const roots = managedInstallRoots();
  if (roots.length === 0)
    return; // plain npm/global install: the generic search roots cover it
  for (const root of roots)
    assert.ok(fs.existsSync(path.join(root, '@earendil-works')), `${root} is not a node_modules root`);
  // Highest release first, so targets[0] is the version Pi is most likely running.
  const versions = roots.map((root) => path.basename(path.dirname(root)));
  assert.deepEqual(versions, versions.slice().sort((a, b) => compareVersions(b, a)));
});

test('compareVersions orders numerically, not lexically', () => {
  assert.equal(compareVersions('1.9.0', '1.10.0'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
  assert.equal(compareVersions('1.9.0', '1.9.0'), 0);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
});

test('isTuiChunk rejects a chunk that only looks similar', () => {
  assert.equal(isTuiChunk('applyLineResets(lines){'), false);
  assert.equal(isTuiChunk(''), false);
});

test('locator finds the live runtime bundle, not just node_modules', { skip: !bundleFile && 'no runtime bundle on this machine' }, () => {  assert.ok(bundleFile, 'expected a runtime bundle target');
  const source = readBundle();
  for (const anchor of BUNDLE_IDENTITY_ANCHORS)
    assert.ok(source.includes(anchor), `missing anchor: ${anchor}`);
  assert.ok(isTuiChunk(source));
});

test('locator still recognises the chunk AFTER patching', { skip: !bundleFile && 'no runtime bundle on this machine' }, () => {
  // Regression: an earlier version keyed chunk identity on the pristine call
  // site, so a patched bundle became invisible and `check` reported a false
  // negative on the live runtime path.
  const patched = patchBundleSource(readPristine());
  assert.ok(isTuiChunk(patched), 'patched chunk must still be discoverable');
});

test('patch is idempotent and reversible byte-for-byte', { skip: !bundleFile && 'no runtime bundle on this machine' }, () => {
  const original = readPristine();
  const patched = patchBundleSource(original);

  assert.ok(patched !== original, 'patch must change the source');
  assert.ok(patched.includes(PERSIAN_BIDI_PATCH_START));
  for (const edit of BUNDLE_EDITS)
    assert.ok(bundleEditApplied(patched, edit), `${edit.label} must be applied`);

  // Re-applying must be a no-op.
  assert.equal(patchBundleSource(patched), patched);

  // Reversing must return the exact original bytes.
  assert.equal(unpatchBundleSource(patched), original);
});

test('patch refuses to guess when an anchor is missing', () => {
  assert.throws(() => patchBundleSource('const x = 1;'), /anchor/i);
});

// ---------------------------------------------------------------------------
// Anchors are per-release variant lists: whichever layout the installed
// bundle has, exactly one variant must match and it must round-trip.
// ---------------------------------------------------------------------------

test('every anchor variant patches and reverses on its own', () => {
  for (const edit of BUNDLE_EDITS) {
    assert.ok(edit.pairs.length > 0, `${edit.id} needs at least one pair`);
    for (const pair of edit.pairs) {
      const source = `var a=1;${pair.original};var b=2;`;
      const patched = applyBundleEdit(source, edit, 'patch');
      assert.ok(patched.includes(pair.patched), `${edit.label}: variant was not applied`);
      assert.equal(applyBundleEdit(patched, edit, 'unpatch'), source, `${edit.label}: variant did not reverse`);
    }
  }
});

test('an ambiguous anchor refuses instead of picking one', () => {
  const edit = BUNDLE_EDITS[0];
  const duplicated = `${edit.pairs[0].original}${edit.pairs[0].original}`;
  assert.throws(() => applyBundleEdit(duplicated, edit, 'patch'), /found 2/);
});

test('a variant list never matches two variants at once', () => {
  // Guards the failure mode where a new release's anchor is a superset of an
  // older one and both match the same source.
  for (const edit of BUNDLE_EDITS) {
    for (const left of edit.pairs) {
      for (const right of edit.pairs) {
        if (left === right) continue;
        assert.ok(!left.original.includes(right.original), `${edit.label}: ${right.original} is a subset of ${left.original}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Regression: the 1.0.1 incident. An older build matched its patch markers on
// the FULL versioned string, so it could not strip a newer block, appended a
// second copy of the helpers, and Pi died at startup with
// "Identifier 'PI_FA_SEGMENTER' has already been declared".
// ---------------------------------------------------------------------------

test('an older-version block is stripped, not duplicated', { skip: !bundleFile && 'no runtime bundle on this machine' }, () => {
  const clean = patchBundleSource(readPristine());
  const olderBlock = [
    '// PI_PERSIAN_RTL_BUNDLE_PATCH_START v1.0.0',
    'const PI_FA_SEGMENTER = new Intl.Segmenter("fa", { granularity: "grapheme" });',
    '// PI_PERSIAN_RTL_BUNDLE_PATCH_END',
    '',
  ].join('\n');

  // Exactly what 1.0.1 wrote: the newer block survived, its own was appended.
  const corrupted = clean + olderBlock;
  assert.equal(corrupted.split('PI_PERSIAN_RTL_BUNDLE_PATCH_START').length - 1, 2);

  const repaired = patchBundleSource(corrupted);
  assert.equal(
    repaired.split('PI_PERSIAN_RTL_BUNDLE_PATCH_START').length - 1,
    1,
    're-patching must leave exactly one helper block',
  );
  assert.equal(repaired, clean, 're-patching repairs the file to a clean single-block patch');
  assert.equal(repaired.split('PI_FA_SEGMENTER = new Intl').length - 1, 1);
});

test('the patcher refuses to emit a file with two helper blocks', () => {
  const { assertSingleHelperBlock } = require('../lib/patch.cjs');
  const two = '// PI_PERSIAN_RTL_BUNDLE_PATCH_START v1.0.0\n// PI_PERSIAN_RTL_BUNDLE_PATCH_START v1.2.0\n';
  assert.throws(() => assertSingleHelperBlock(two, 'test'), /expected exactly 1 helper block but found 2/);
  assert.throws(() => assertSingleHelperBlock('no markers here', 'test'), /found 0/);
  assert.doesNotThrow(() => assertSingleHelperBlock('// PI_PERSIAN_RTL_BUNDLE_PATCH_START v1.2.0\n', 'test'));
});

test('patched bundle is still valid ESM', { skip: !bundleFile && 'no runtime bundle on this machine' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-rtl-esm-'));
  const file = path.join(dir, 'chunk.mjs');
  try {
    fs.writeFileSync(file, patchBundleSource(readPristine()), 'utf8');
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
  finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('injected helpers work inside the real bundle module', { skip: !bundleFile && 'no runtime bundle on this machine' }, async () => {
  const dir = path.dirname(bundleFile);
  const probe = path.join(dir, `.pi-rtl-probe-${process.pid}-${Date.now()}.mjs`);
  const RLI = '\u2067';
  const PDI = '\u2069';
  try {
    // The probe must live beside the real chunks so relative imports resolve.
    const patched = patchBundleSource(readPristine());
    fs.writeFileSync(probe, `${patched}\nexport { applyBidiTerminalOutput, piFaCaretColumn };\n`, 'utf8');

    const mod = await import(pathToFileURL(probe).href);
    assert.equal(typeof mod.applyBidiTerminalOutput, 'function');
    assert.equal(typeof mod.piFaCaretColumn, 'function');

    const savedMode = process.env.PI_PERSIAN_RTL_MODE;
    try {
      // Native mode: logical order + isolation, for terminals with BiDi.
      process.env.PI_PERSIAN_RTL_MODE = 'native';
      const out = mod.applyBidiTerminalOutput('سلام دنیا', 40);
      assert.equal(out, ' '.repeat(31) + RLI + 'سلام دنیا' + PDI);

      // LTR-first lines must pass through untouched.
      assert.equal(mod.applyBidiTerminalOutput('hello سلام', 40), 'hello سلام');

      // Caret math uses the bundle's own visibleWidth.
      assert.equal(mod.piFaCaretColumn('', 'سلام', 40), 40);
      assert.equal(mod.piFaCaretColumn('سلام', 'سلام', 40), 36);

      // Visual mode: application-side reorder, for terminals without BiDi.
      process.env.PI_PERSIAN_RTL_MODE = 'visual';
      process.env.PI_PERSIAN_RTL_ALIGN = 'left';
      assert.equal(mod.applyBidiTerminalOutput('سلام', 40), 'مالس');

      // Both modes right-align a line the layout frame already padded.
      delete process.env.PI_PERSIAN_RTL_ALIGN;
      process.env.PI_PERSIAN_RTL_MODE = 'native';
      const framed = mod.applyBidiTerminalOutput('سلام دنیا' + ' '.repeat(31), 40);
      assert.equal(framed, ' '.repeat(31) + RLI + 'سلام دنیا' + PDI);
    }
    finally {
      if (savedMode === undefined) delete process.env.PI_PERSIAN_RTL_MODE;
      else process.env.PI_PERSIAN_RTL_MODE = savedMode;
      delete process.env.PI_PERSIAN_RTL_ALIGN;
    }
  }
  finally {
    fs.rmSync(probe, { force: true });
  }
});

// ---------------------------------------------------------------------------
// Legacy layout (Pi < 1.0) — round-tripped against a real legacy install
// ---------------------------------------------------------------------------

const legacyTarget = targets.legacy[0]?.file;

/**
 * Find a PRISTINE copy of a legacy file to use as a fixture.
 *
 * Prefers a backup left by a previous patch; otherwise falls back to the live
 * file, but only when nothing has patched it yet (a patched file is not a
 * valid "before" fixture).
 *
 * The result must also actually be the unbundled Pi <1.0 layout. Pi 1.9 still
 * ships an `@earendil-works/pi-tui/dist`, but it is dead code whose `tui.js` no
 * longer contains the call site, so it is not a fixture - it is a decoy.
 */
function pristineLegacyFile(dir, name, anchor) {
  const live = path.join(dir, name);
  const candidates = [
    live + '.pi-persian-rtl.bak',
    live + '.pi-persian-rtl-bundle.bak',
    live,
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const source = fs.readFileSync(candidate, 'utf8');
    if (source.includes('PI_PERSIAN_RTL_PATCH_START') || source.includes('PI_PERSIAN_RTL_BUNDLE_PATCH_START'))
      continue;
    if (!source.includes(anchor)) continue;
    return candidate;
  }
  return undefined;
}

const legacyUtilsFixture = legacyTarget ? pristineLegacyFile(legacyTarget, 'utils.js', LEGACY_UTILS_MARKER) : undefined;
const legacyTuiFixture = legacyTarget ? pristineLegacyFile(legacyTarget, 'tui.js', LEGACY_CALL_ORIGINAL) : undefined;
const haveLegacyFixtures = Boolean(legacyUtilsFixture && legacyTuiFixture);

test('legacy helper block exports what the legacy import needs', () => {
  const block = legacyHelperBlock();
  assert.ok(block.includes('export function applyBidiTerminalOutput('));
  assert.ok(block.includes('export function piFaCaretColumn('));
});

test('legacy patch applies and reverts against a real legacy install', { skip: !haveLegacyFixtures && 'no pristine legacy fixtures on this machine' }, () => {
  const { patchLegacyDir, restoreLegacyDir } = require('../lib/patch.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-rtl-legacy-'));
  const utils = path.join(dir, 'utils.js');
  const tui = path.join(dir, 'tui.js');
  const pristineUtils = fs.readFileSync(legacyUtilsFixture, 'utf8');
  const pristineTui = fs.readFileSync(legacyTuiFixture, 'utf8');
  try {
    fs.writeFileSync(utils, pristineUtils, 'utf8');
    fs.writeFileSync(tui, pristineTui, 'utf8');

    const applied = patchLegacyDir(dir);
    assert.ok(applied.changed);

    const patchedUtils = fs.readFileSync(utils, 'utf8');
    const patchedTui = fs.readFileSync(tui, 'utf8');
    assert.ok(patchedUtils.includes(PERSIAN_BIDI_PATCH_START));
    assert.ok(patchedUtils.includes('export function applyBidiTerminalOutput('));
    assert.ok(patchedTui.includes('import { applyBidiTerminalOutput,'));
    assert.ok(patchedTui.includes('applyBidiTerminalOutput(line, this.terminal.columns)'));
    assert.ok(patchedTui.includes('piFaCaretColumn(beforeMarker, lines[row], this.terminal.columns)'));

    execFileSync(process.execPath, ['--check', utils], { stdio: 'pipe' });
    execFileSync(process.execPath, ['--check', tui], { stdio: 'pipe' });

    // Idempotent.
    const reapplied = patchLegacyDir(dir);
    assert.equal(reapplied.changed, false);

    const reverted = restoreLegacyDir(dir);
    assert.ok(reverted.restored);
    assert.equal(fs.readFileSync(utils, 'utf8'), pristineUtils);
    assert.equal(fs.readFileSync(tui, 'utf8'), pristineTui);
  }
  finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
