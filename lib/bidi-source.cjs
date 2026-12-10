'use strict';

/**
 * BiDi helper source that gets injected into Pi's *runtime bundle*.
 *
 * Unlike the upstream pi-persian-rtl patch, this block is injected into the
 * minified `dist/bundle/chunks/chunk-*.js` file that Pi actually executes.
 *
 * The block is self-contained except for three helpers that already live in
 * the host module scope of that chunk (verified present in Pi 1.0.0):
 *
 *   normalizeTerminalOutput(str) -> string
 *   visibleWidth(str)            -> number   (ANSI-aware)
 *   extractAnsiCode(str, i)      -> { length } | undefined
 *
 * It deliberately does NOT rely on the host's `graphemeSegmenter` binding:
 * the bundle contains more than one module region and a second
 * `var graphemeSegmenter` exists further down the file, so depending on it
 * would be fragile. We own our segmenter instead.
 *
 * Two hard-won details are encoded here:
 *
 * 1. Pi's layout frame (renderLayoutFrame -> paintBox) pads every line to the
 *    full terminal width BEFORE applyLineResets runs. So the line arrives
 *    already `columns` wide and a naive `columns - visibleWidth(line)` padding
 *    is always 0. Trailing whitespace must be moved to the front, not added.
 *
 * 2. Windows Terminal does not implement the Unicode Bidirectional Algorithm
 *    (microsoft/terminal#538 is still open), so RLI/PDI are inert there and
 *    text stays in logical order - which reads as reversed. Those terminals
 *    need application-side reordering, so the default mode is chosen from the
 *    terminal rather than assumed.
 */

/**
 * Version-independent marker prefix.
 *
 * Stripping MUST match on the prefix, not the full start marker: otherwise
 * bumping the version makes an older patch block unrecognisable and a
 * re-apply leaves two copies of the helpers behind ("Identifier already
 * declared").
 */
const PERSIAN_BIDI_PATCH_START_PREFIX = '// PI_PERSIAN_RTL_BUNDLE_PATCH_START';
const PERSIAN_BIDI_PATCH_START = `${PERSIAN_BIDI_PATCH_START_PREFIX} v1.3.0`;
const PERSIAN_BIDI_PATCH_END = '// PI_PERSIAN_RTL_BUNDLE_PATCH_END';

const PERSIAN_BIDI_BODY = String.raw`
const PI_FA_SEGMENTER = new Intl.Segmenter("fa", { granularity: "grapheme" });
const PI_FA_RTL_LETTER_REGEX = /(?=\p{Script=Arabic})\p{Letter}/u;
const PI_FA_ANY_LETTER_REGEX = /\p{Letter}/u;
const PI_FA_DIGIT_REGEX = /[0-9\u0660-\u0669\u06f0-\u06f9]/u;
const PI_FA_MARK_OR_JOINER_REGEX = /(?:\p{Mark}|[\u200c\u200d\u2060])/u;
/**
 * Separators that stay inside a number run when they sit BETWEEN digits.
 *
 * Only UBA class CS (plus the Arabic number separators) qualify: ICU and
 * fribidi both keep 1,234.56 and 12/34 intact, while "-" and "+" (ES) and the
 * percent signs (ET) split the number in an RTL paragraph - "کد 123-456" lays
 * out as "456-123 دک". Verified against ICU 74 (ubidi) and fribidi 1.0.16.
 */
const PI_FA_NUMBER_JOINER_REGEX = /^[.,:\u060c\u066b\u066c\/]+$/u;
const PI_FA_WHITESPACE_REGEX = /^\s+$/u;
/** UBA class ES: a separator that splits a number run in an RTL paragraph. */
const PI_FA_ES_REGEX = /^[+\-\u2212]+$/u;
/** UBA class AL punctuation: strong RTL, not a letter. */
const PI_FA_AL_PUNCT_REGEX = /^[\u061b\u061f]+$/u;
const PI_FA_RLI = "\u2067";
const PI_FA_PDI = "\u2069";
const PI_FA_SGR_RESET = "\u001b[0m";

function piFaStripEscapes(str) {
    let out = "";
    let i = 0;
    while (i < str.length) {
        const ansi = extractAnsiCode(str, i);
        if (ansi) {
            i += ansi.length;
            continue;
        }
        out += str[i];
        i++;
    }
    return out;
}

/**
 * Terminals that implement the Unicode Bidirectional Algorithm themselves.
 *
 * Everything else renders the logical character order as-is, so the app has to
 * reorder for them. Getting this list wrong is the difference between readable
 * Persian and a jumble: native mode on a BiDi-less terminal shows the text
 * mirrored, visual mode on a BiDi-capable one double-reverses it.
 *
 * Verified BiDi implementations: VTE (GNOME Terminal, Tilix, Terminator,
 * xfce4-terminal), Konsole, mlterm, iTerm2, Terminal.app.
 *
 * Verified *no* BiDi: kitty (its own docs: "kitty does not support BIDI"),
 * Alacritty, foot, st, WezTerm, conhost/Windows Terminal (microsoft/terminal#538).
 */
function piFaTerminalSupportsBidi() {
    if (process.env.PI_PERSIAN_RTL_TERMINAL_BIDI === "1" || process.env.PI_PERSIAN_RTL_TERMINAL_BIDI === "true")
        return true;
    if (process.env.PI_PERSIAN_RTL_TERMINAL_BIDI === "0" || process.env.PI_PERSIAN_RTL_TERMINAL_BIDI === "false")
        return false;
    if (process.env.WT_SESSION || process.env.WT_PROFILE_ID)
        return false;
    if (process.platform === "win32")
        return false;

    const term = (process.env.TERM || "").toLowerCase();
    const program = (process.env.TERM_PROGRAM || "").toLowerCase();

    // Explicitly BiDi-capable.
    if (process.env.VTE_VERSION || process.env.KONSOLE_VERSION)
        return true;
    if (program === "iterm.app" || program === "apple_terminal")
        return true;
    if (term.includes("mlterm"))
        return true;

    // Explicitly not - naming them keeps the answer stable if someone's shell
    // exports TERM without the terminal's own marker.
    if (process.env.KITTY_WINDOW_ID || term.includes("kitty"))
        return false;
    if (process.env.ALACRITTY_WINDOW_ID || program.includes("alacritty"))
        return false;
    if (term.includes("foot") || term === "st-256color" || term.includes("wezterm"))
        return false;

    // Unknown terminal: most of them do not implement BiDi, and printing
    // reversed text is the worse failure of the two.
    return false;
}

function piFaMode() {
    const configured = (process.env.PI_PERSIAN_RTL_MODE || "").trim().toLowerCase();
    if (configured === "off" || configured === "none" || configured === "disabled")
        return "off";
    if (configured === "visual" || configured === "fallback" || configured === "legacy")
        return "visual";
    if (configured === "native" || configured === "bidi")
        return "native";
    // No explicit choice: pick what the terminal can actually render.
    return piFaTerminalSupportsBidi() ? "native" : "visual";
}

function piFaAlign() {
    const configured = (process.env.PI_PERSIAN_RTL_ALIGN || "right").trim().toLowerCase();
    if (configured === "left" || configured === "none" || configured === "off")
        return "left";
    return "right";
}

function piFaCaretFixEnabled() {
    const configured = (process.env.PI_PERSIAN_RTL_CARET || "on").trim().toLowerCase();
    return !(configured === "off" || configured === "none" || configured === "disabled" || configured === "0" || configured === "false");
}

/**
 * Drop trailing spaces/tabs from a raw line.
 *
 * Pi's layout frame pads lines out to the terminal width before we see them,
 * so the right-alignment padding has to be relocated, not appended.
 */
function piFaTrimTrailingWhitespace(str) {
    let end = str.length;
    while (end > 0) {
        const ch = str[end - 1];
        if (ch === " " || ch === "\t")
            end--;
        else
            break;
    }
    return end === str.length ? str : str.slice(0, end);
}

function piFaRawDirection(segment) {
    if (PI_FA_DIGIT_REGEX.test(segment))
        return "digit";
    if (PI_FA_RTL_LETTER_REGEX.test(segment))
        return "rtl";
    if (PI_FA_ANY_LETTER_REGEX.test(segment))
        return "ltr";
    if (PI_FA_AL_PUNCT_REGEX.test(segment))
        return "rtl";
    if (PI_FA_ES_REGEX.test(segment))
        return "es";
    if (PI_FA_MARK_OR_JOINER_REGEX.test(segment))
        return "joiner";
    return "neutral";
}

function piFaFirstStrongDirection(units) {
    for (const unit of units) {
        if (unit.raw === "rtl")
            return "rtl";
        if (unit.raw === "ltr")
            return "ltr";
    }
    return "ltr";
}

/**
 * Direction of the nearest strong character, used by the neutral-resolution
 * rules (UBA N1/N2).
 *
 * neut overrides dir for Arabic-Indic digits: UBA class AN is laid out
 * left-to-right inside its own run, but it counts as RTL when a neighbouring
 * neutral is being resolved. Without that distinction "خط ۴۲ — Foo" glues the
 * digits and the Latin word into one island and the order comes out wrong.
 */
function piFaNearestDirection(units, index, step) {
    for (let i = index + step; i >= 0 && i < units.length; i += step) {
        const dir = units[i].neut || units[i].dir;
        if (dir === "rtl" || dir === "ltr")
            return dir;
    }
    return undefined;
}

function piFaNearestRaw(units, index, step) {
    for (let i = index + step; i >= 0 && i < units.length; i += step) {
        const raw = units[i].raw;
        if (raw !== "neutral" && raw !== "joiner")
            return raw;
        if (!PI_FA_WHITESPACE_REGEX.test(units[i].text))
            return raw;
    }
    return undefined;
}

function piFaIsArabicDigit(segment) {
    return /^[\u0660-\u0669\u06f0-\u06f9]+$/u.test(segment);
}

function piFaResolveDirections(inputUnits, baseDirection) {
    const units = inputUnits.map((unit) => ({
        ...unit,
        dir: unit.raw === "digit" ? "ltr" : unit.raw,
        neut: unit.raw === "digit" ? (piFaIsArabicDigit(unit.text) ? "rtl" : "ltr") : undefined,
    }));

    for (let i = 0; i < units.length; i++) {
        if (units[i].raw !== "joiner")
            continue;
        const prev = piFaNearestDirection(units, i, -1);
        const next = piFaNearestDirection(units, i, 1);
        units[i].dir = prev === "rtl" || next === "rtl" ? "rtl" : (prev || next || baseDirection);
    }

    for (let i = 0; i < units.length; i++) {
        if (units[i].raw !== "neutral")
            continue;
        if (!PI_FA_NUMBER_JOINER_REGEX.test(units[i].text))
            continue;
        const prevRaw = piFaNearestRaw(units, i, -1);
        const nextRaw = piFaNearestRaw(units, i, 1);
        // A separator only joins the number when it sits BETWEEN two digits,
        // so 3.14 and 1,234.56 are one LTR run while the dot in "10." belongs
        // to the RTL paragraph and mirrors to the other side of the digits.
        if (prevRaw === "digit" && nextRaw === "digit")
            units[i].dir = "ltr";
    }

    for (let i = 0; i < units.length; i++) {
        if (units[i].dir === "rtl" || units[i].dir === "ltr")
            continue;
        // An ES separator takes the paragraph direction instead of following
        // its neighbours, so "کد 123-456" reads as "456-123 دک" exactly like
        // ICU and fribidi lay it out. CS separators (.,:،/ ) do the opposite:
        // they join the number run when they sit between digits.
        if (units[i].raw === "es") {
            units[i].dir = baseDirection;
            continue;
        }
        const prev = piFaNearestDirection(units, i, -1);
        const next = piFaNearestDirection(units, i, 1);
        units[i].dir = prev && prev === next ? prev : baseDirection;
    }

    return units;
}

function piFaReverseUnits(units) {
    return units.slice().reverse();
}

function piFaReorderRtlUnits(inputUnits) {
    const units = piFaResolveDirections(inputUnits, "rtl");
    const runs = [];
    let current = [];
    let currentDirection;

    const flush = () => {
        if (current.length > 0) {
            runs.push({ dir: currentDirection, units: current });
            current = [];
            currentDirection = undefined;
        }
    };

    for (const unit of units) {
        if (currentDirection === undefined || currentDirection === unit.dir) {
            current.push(unit);
            currentDirection = unit.dir;
        }
        else {
            flush();
            current.push(unit);
            currentDirection = unit.dir;
        }
    }
    flush();

    const visual = [];
    for (const run of runs.reverse()) {
        visual.push(...(run.dir === "rtl" ? piFaReverseUnits(run.units) : run.units));
    }
    return visual;
}

/**
 * Reorder a line whose base direction is LTR (an English sentence carrying a
 * Persian word), so the embedded RTL runs are mirrored for terminals without
 * BiDi.
 *
 * Directions are resolved with an LTR base first: a neutral between an RTL run
 * and the paragraph start/end belongs to the paragraph, not to the run. Without
 * that, a closing quote after a Persian word is dragged into the run and lands
 * on the wrong side.
 */
function piFaReorderLtrUnits(inputUnits) {
    const units = piFaResolveDirections(inputUnits, "ltr");
    const visual = [];
    let i = 0;

    while (i < units.length) {
        if (units[i].dir !== "rtl") {
            visual.push(units[i]);
            i++;
            continue;
        }

        let end = i;
        while (end < units.length && units[end].dir === "rtl")
            end++;

        let contentEnd = end;
        while (contentEnd > i && PI_FA_WHITESPACE_REGEX.test(units[contentEnd - 1].text))
            contentEnd--;

        visual.push(...piFaReorderRtlUnits(units.slice(i, contentEnd)));
        visual.push(...units.slice(contentEnd, end));
        i = end;
    }

    return visual;
}

function piFaPushTextUnits(units, text, code) {
    for (const { segment } of PI_FA_SEGMENTER.segment(text)) {
        let buffered = "";
        for (const character of segment) {
            if (character === "\u200c" || character === "\u200d") {
                if (buffered) {
                    units.push({ text: buffered, raw: piFaRawDirection(buffered), code });
                    buffered = "";
                }
                units.push({ text: character, raw: "joiner", code });
            }
            else {
                buffered += character;
            }
        }
        if (buffered)
            units.push({ text: buffered, raw: piFaRawDirection(buffered), code });
    }
}

function piFaTextUnits(str) {
    const units = [];
    piFaPushTextUnits(units, str, "");
    return units;
}

/**
 * Grapheme units that carry the ANSI state in effect at their position, so the
 * visual fallback can reorder text without discarding colour.
 */
function piFaStyledTextUnits(str) {
    const units = [];
    let code = "";
    let text = "";
    let i = 0;
    while (i < str.length) {
        const ansi = extractAnsiCode(str, i);
        if (ansi) {
            if (text) {
                piFaPushTextUnits(units, text, code);
                text = "";
            }
            code += ansi.code;
            i += ansi.length;
            continue;
        }
        text += str[i];
        i++;
    }
    if (text)
        piFaPushTextUnits(units, text, code);
    return units;
}

function piFaEmitUnits(units) {    let out = "";
    let active;
    for (const unit of units) {
        if (unit.code !== active) {
            // Reset first so a style never bleeds into a reordered neighbour.
            out += (active === undefined ? "" : PI_FA_SGR_RESET) + unit.code;
            active = unit.code;
        }
        out += unit.text;
    }
    return out;
}

function piFaSafeWidth(width) {
    return Number.isFinite(width) ? Math.max(0, width) : undefined;
}

function piFaRightPad(plain, width) {
    if (piFaAlign() !== "right")
        return 0;
    const safeWidth = piFaSafeWidth(width);
    const pad = (safeWidth === undefined ? visibleWidth(plain) : safeWidth) - visibleWidth(plain);
    return Math.max(0, pad);
}

/**
 * Decide whether a line should be treated as an RTL paragraph.
 * Returns the escape-free text plus its grapheme units when it is.
 */
function piFaRtlLineInfo(normalized) {
    const plain = piFaStripEscapes(normalized);
    if (!PI_FA_RTL_LETTER_REGEX.test(plain))
        return undefined;
    const units = piFaTextUnits(plain);
    if (piFaFirstStrongDirection(units) !== "rtl")
        return undefined;
    return { plain, units };
}

/**
 * Mirror a mouse selection for an RTL-reordered line.
 *
 * Pi applies the selection highlight in applySelection() BEFORE
 * applyLineResets() reorders the line, so the highlight lands on the logical
 * characters that sat at the dragged screen columns - and the reorder then
 * carries those characters to the opposite side. The user sees the highlight
 * mirrored.
 *
 * The reordered line is exactly the mirror of the logical line, so the column
 * mapping inverts as (lineWidth - 1 - col).
 *
 * Only the highlight path is patched. getActiveSelectionText() reads
 * previousScreen, which already holds the REORDERED lines, so its raw column
 * mapping is correct and must not be mirrored again.
 */
function piFaMirrorSelection(line, selection) {
    if (!selection)
        return selection;
    if (piFaMode() === "off")
        return selection;
    const lineWidth = visibleWidth(line);
    if (lineWidth <= 0)
        return selection;
    const body = piFaTrimTrailingWhitespace(normalizeTerminalOutput(line));
    if (!piFaRtlLineInfo(body))
        return selection;

    const flip = (col) => Math.max(0, Math.min(lineWidth - 1, lineWidth - 1 - col));
    const startCol = flip(selection.start.col);
    const endCol = flip(selection.end.col);

    // Mirroring inverts direction, so a single-row range can come back reversed.
    if (selection.start.row === selection.end.row && startCol > endCol)
        return { start: { ...selection.start, col: endCol }, end: { ...selection.end, col: startCol } };
    return { start: { ...selection.start, col: startCol }, end: { ...selection.end, col: endCol } };
}

function applyBidiTerminalOutput(str, width) {
    const normalized = normalizeTerminalOutput(str);
    const mode = piFaMode();
    if (mode === "off")
        return normalized;

    // Move the frame's trailing padding to the front instead of adding more.
    const body = piFaTrimTrailingWhitespace(normalized);
    const info = piFaRtlLineInfo(body);
    if (!info) {
        // LTR-first line: there is nothing to right-align, but a Persian word
        // embedded in it still has to be reordered on a terminal that cannot
        // do it. Use the untrimmed line so the layout frame's padding survives.
        if (mode === "visual" && PI_FA_RTL_LETTER_REGEX.test(piFaStripEscapes(normalized)))
            return piFaEmitUnits(piFaReorderLtrUnits(piFaStyledTextUnits(normalized)));
        return normalized;
    }

    const pad = " ".repeat(piFaRightPad(info.plain, width));

    if (mode === "visual") {
        // Application-side reordering for terminals without BiDi. Colour is
        // preserved by carrying the ANSI state with each grapheme.
        const styled = piFaStyledTextUnits(body);
        const visualUnits = piFaFirstStrongDirection(styled) === "rtl"
            ? piFaReorderRtlUnits(styled)
            : piFaReorderLtrUnits(styled);
        return pad + piFaEmitUnits(visualUnits);
    }

    // Native mode: keep logical Unicode order. The terminal's own BiDi engine
    // reorders it; RLI/PDI only establish the paragraph boundary.
    return pad + PI_FA_RLI + body + PI_FA_PDI;
}

/**
 * Correct the caret column for a right-aligned, RTL-isolated line.
 *
 * Pi computes the cursor column in extractCursorPosition() and only then
 * applies line padding in applyLineResets(), so the padding shifts the text
 * out from under the caret. Additionally, an RTL paragraph mirrors the glyph
 * order, so a logical caret at index k lands at visual column (total - k).
 *
 *   0 (before the first logical char) -> right edge of the content
 *   n (after the last logical char)   -> left edge of the content
 */
function piFaCaretColumn(beforeMarker, fullLine, width) {
    const logical = visibleWidth(beforeMarker);
    if (!piFaCaretFixEnabled())
        return logical;
    if (piFaMode() === "off")
        return logical;

    const body = piFaTrimTrailingWhitespace(normalizeTerminalOutput(fullLine));
    const info = piFaRtlLineInfo(body);
    if (!info)
        return logical;

    const total = visibleWidth(info.plain);
    const pad = piFaRightPad(info.plain, width);
    return pad + Math.max(0, total - logical);
}
`;

const PERSIAN_BIDI_HELPERS = [
  PERSIAN_BIDI_PATCH_START,
  PERSIAN_BIDI_BODY.replace(/^\n/u, ''),
  PERSIAN_BIDI_PATCH_END,
].join('\n');

/**
 * Build the helper block in a sandbox for unit testing.
 *
 * `extractAnsiCode` is modelled as an object with `.length`, matching Pi's
 * bundled implementation (the non-bundled pi-tui returns a plain string; both
 * work because the helpers only read `.length`).
 */
function createBidiTestRuntime(overrides = {}) {
  const source = PERSIAN_BIDI_BODY
    .concat('\nreturn { applyBidiTerminalOutput, piFaCaretColumn, piFaMirrorSelection, piFaMode, piFaAlign, piFaRightPad, piFaRtlLineInfo, piFaTrimTrailingWhitespace, piFaStyledTextUnits, piFaEmitUnits, piFaTerminalSupportsBidi, piFaReorderRtlUnits, piFaTextUnits };\n');

  const graphemeSegmenter = new Intl.Segmenter('fa', { granularity: 'grapheme' });
  const normalizeTerminalOutput = overrides.normalizeTerminalOutput ?? ((value) => value);
  const extractAnsiCode = overrides.extractAnsiCode ?? ((value, index) => {
    if (value.charCodeAt(index) !== 0x1b) return undefined;
    const rest = value.slice(index);
    const csi = /^\x1b\[[0-?]*[ -/]*[@-~]/u.exec(rest);
    if (csi) return { code: csi[0], length: csi[0].length };
    const osc = /^\x1b\][^\x07]*(?:\x07|\x1b\\)/u.exec(rest);
    return osc ? { code: osc[0], length: osc[0].length } : undefined;
  });
  // Narrow-column approximation: one column per grapheme cluster, escape
  // sequences and joiner/mark-only clusters contribute zero.
  const visibleWidth = overrides.visibleWidth ?? ((value) => {
    let text = '';
    let i = 0;
    while (i < value.length) {
      const ansi = extractAnsiCode(value, i);
      if (ansi) {
        i += ansi.length;
        continue;
      }
      text += value[i];
      i += 1;
    }
    let width = 0;
    for (const { segment } of graphemeSegmenter.segment(text)) {
      if (/^[\u200c\u200d\u2060\p{Mark}]+$/u.test(segment)) continue;
      width += 1;
    }
    return width;
  });

  const factory = new Function(
    'normalizeTerminalOutput',
    'visibleWidth',
    'extractAnsiCode',
    source,
  );

  return factory(normalizeTerminalOutput, visibleWidth, extractAnsiCode);
}

module.exports = {
  PERSIAN_BIDI_BODY,
  PERSIAN_BIDI_HELPERS,
  PERSIAN_BIDI_PATCH_START,
  PERSIAN_BIDI_PATCH_START_PREFIX,
  PERSIAN_BIDI_PATCH_END,
  createBidiTestRuntime,
};
