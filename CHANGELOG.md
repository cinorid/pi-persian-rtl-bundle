# Changelog

## 1.3.0

- **Mode auto-detection was wrong for most Linux terminals.** Anything that was
  not Windows was assumed to implement BiDi, so kitty, Alacritty, foot, st,
  xterm and WezTerm all got `native` — logical order inside RLI/PDI on a
  terminal that cannot reorder it, i.e. mirrored words and disconnected Arabic
  joining. Detection now names the implementations that exist (VTE, Konsole,
  mlterm, iTerm2, Terminal.app) and defaults to `visual` everywhere else.
- kitty needs `force_ltr yes` in `kitty.conf` in addition to `visual` mode: it
  reverses word order inside RTL runs on its own, so it undoes any in-process
  reorder. See the README.
- **BiDi parity with ICU.** The visual reorderer is now checked against ICU 74's
  `ubidi_writeReordered` over a corpus of mixed Persian/Latin/digit lines (the
  ones a user typed while reporting a broken rendering), and matches on all 29.
  Fixed along the way:
  - a separator only joins a number when digits sit on BOTH sides, so `10.` puts
    the dot on the RTL side of the digits like ICU does, while `1,234.56` stays
    intact;
  - `-` and `+` never join a number in an RTL paragraph, so `کد 123-456` reads
    `456-123 دک` and a phone number is no longer silently reordered;
  - percent signs take the paragraph direction instead of the number's;
  - Arabic-Indic digits (UBA class AN) count as RTL when a neighbouring neutral
    is resolved, but stay left-to-right inside their own run;
  - a Persian word embedded in an **English-first** line is reordered instead of
    being passed through untouched (`hello سلام hello` now renders `hello مالس hello`);
  - a neutral between an RTL run and the paragraph edge belongs to the paragraph,
    so a closing quote no longer migrates into the run.
- **Support Pi 1.9.** Pi's bundler changed all three bundle anchors, and because
  the patcher refuses to write when an anchor is missing, 1.2.0 silently
  patched *nothing* on 1.9 — it also fell back to the dead `pi-tui/dist` path
  and warned on every start. Anchor vocabulary now lives in
  `lib/bundle-anchors.cjs` as per-call-site **variant lists**; the patcher uses
  whichever variant the installed bundle contains and still requires exactly
  one match.
- Bundle anchors for 1.9:
  - call site — `normalizeTerminalOutput(line.replaceAll(CURSOR_MARKER,""))`
    (1.0-1.8 passed `line` straight through);
  - caret — 1.9 exposes `beforeMarker` and strips the marker in the return
    expression, so the full line is `line.replaceAll(CURSOR_MARKER,"")`.
- **Find managed installs.** Pi lives outside every `node_modules` tree, so the
  CLI used to report `live path: NOT FOUND` on a default managed install.
  `PI_MANAGED_INSTALL_ROOT/releases/*/node_modules` (or
  `~/.pi/agent/install/releases/*/node_modules`) is now searched, highest
  release first.

## 1.2.0

- **Fix mirrored text selection.** Pi applies the selection highlight in
  `applySelection()` *before* `applyLineResets()` reorders the line, so the
  highlight landed on the logical characters at the dragged screen columns and
  the reorder then carried them to the opposite side — you selected Persian
  text and the highlight appeared mirrored elsewhere. The reordered line is
  exactly the mirror of the logical line, so the column mapping inverts as
  `lineWidth - 1 - col`; only the highlight call site is patched.
- The copy path (`getActiveSelectionText()`) is deliberately **not** patched. It
  reads `previousScreen`, which already holds the reordered lines, so its raw
  column mapping was already correct and mirroring it again would break
  copying.
- **Refuse to write a file with two helper blocks.** `assertSingleHelperBlock()`
  now guards every write, because this failure mode is not theoretical — see
  the incident note below.
- Test count 34 -> 41, including a regression test that reproduces the incident
  and proves re-patching repairs the file.

### Incident: 1.0.1 could brick Pi at startup

Versions before 1.1.0 matched their patch markers on the **full versioned**
string. Running 1.0.1 against a bundle that already carried a newer block meant
it could not strip that block, so it appended a second copy of the helpers:

```
SyntaxError: Identifier 'PI_FA_SEGMENTER' has already been declared
    at chunk-2KTBZM5G.js:550
```

Pi then failed to start at all — including `pi remove`, which loads the bundle
before it can uninstall anything. Recovery is to restore the backup:

```sh
cp "<chunk>.js.pi-persian-rtl-bundle.bak" "<chunk>.js"
```

1.1.0 fixed the cause by matching markers on a version-independent prefix, so
any version can strip any other version's block. 1.2.0 adds the write guard.

**If you have any 1.0.x installed, remove it before applying a newer patch.**

## 1.1.0

Two bugs that made Persian still render wrong in a real terminal, both found by
screenshotting the live TUI in Windows Terminal.

- **Right-alignment never happened.** Pi's layout frame
  (`renderLayoutFrame` -> `paintBox`) pads every line out to the terminal width
  *before* `applyLineResets()` runs, so `columns - visibleWidth(line)` was
  always `0`. Trailing padding is now relocated to the front instead of added,
  and a bare line and a frame-padded line produce identical output.
- **Mode default was wrong for most terminals.** Windows Terminal does not
  implement the Unicode Bidirectional Algorithm (microsoft/terminal#538, open
  since 2019) and neither does conhost, so `native` mode's RLI/PDI were inert
  and Persian stayed reversed. The mode is now auto-detected: Windows Terminal
  / win32 -> `visual`, elsewhere -> `native`. Explicit
  `PI_PERSIAN_RTL_MODE` still wins; `PI_PERSIAN_RTL_TERMINAL_BIDI=true|false`
  overrides just the probe.
- **Visual mode no longer discards colour.** It reorders graphemes while
  carrying the ANSI state with each one, so a BiDi-less terminal keeps syntax
  highlighting instead of losing all styling.
- **Upgrade fix:** the patch start marker is now matched by its
  version-independent prefix. Bumping the version previously made an older
  patch block unrecognisable, so re-applying left two copies of the helpers and
  the bundle failed to load with "Identifier already declared".
- Test count 22 -> 34.

## 1.0.1

- **Fix package-root resolution when a package's `exports` map blocks
  `./package.json`.** Pi 1.0 declares such a map, so
  `require.resolve('@earendil-works/pi-coding-agent/package.json')` always threw
  `ERR_PACKAGE_PATH_NOT_EXPORTED`. `piPackageRoots()` depended on that call, so
  its primary discovery path never worked for Pi 1.0 and only the ancestor-walk
  fallback was finding the install. `resolvePackageRoot()` now resolves the
  package entry point and walks up to the directory whose `package.json`
  declares the name. The require is injectable, so the walk-up is unit-tested
  against a synthetic package tree.
- CI: pin the Pi version per Node version and assert the expected runtime
  layout. Pi 1.0.0 requires `node >= 22.19.0`, so on Node 20 npm installs
  0.99.2, which has no bundle at all.
- CI: exercise the pre-1.0 legacy patch path against a real Pi 0.99.2 install,
  by falling back to a pristine live install when upstream's `.bak` files are
  absent.
- Test count 20 -> 22.

## 1.0.0

Initial release.

- Patch Pi 1.0's **runtime bundle** (`dist/bundle/chunks/*.js`) instead of the
  unused `node_modules/@earendil-works/pi-tui/dist` copy.
- Minified-tolerant patching: helpers are appended at module scope and the
  exact minified call site is swapped, so no comment markers are required.
- `check` reports the state of the **live** runtime path, and keeps recognising
  a chunk after it has been patched.
- Caret correction for right-aligned RTL lines
  (`pad + (total - logical)`), because `extractCursorPosition()` runs before
  `applyLineResets()`.
- Discovers the npm global prefix on Windows (`%APPDATA%\npm\node_modules`),
  plus macOS/Linux, nvm, fnm, pnpm, bun and Homebrew locations.
- Idempotent `apply`, in-place `restore`, and `doctor`.
- Best-effort support for the pre-1.0 unbundled layout, used only when no
  runtime bundle exists.
- 20 tests, including a probe that imports the real patched bundle chunk.
