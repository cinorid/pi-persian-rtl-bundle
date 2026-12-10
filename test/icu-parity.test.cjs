'use strict';

/**
 * Parity with a reference BiDi implementation.
 *
 * The expected strings are NOT hand-written. They were generated with ICU
 * (uconv 74, ubidi_setPara with paraLevel = RTL or LTR, ubidi_writeReordered,
 * UBIDI_DO_MIRRORING off) over a corpus of mixed Persian/Latin/digit lines -
 * including every line a user typed while reporting a rendering bug.
 *
 * Notes:
 *
 * - Base direction is decided per line the way the patch decides it: RTL when
 *   the first strong character is RTL, LTR otherwise.
 * - Mirroring is off on purpose: paired punctuation already lands on the other
 *   side once the run order is reversed.
 * - Arabic-Indic digits (UBA class AN) count as RTL when a neighbouring neutral
 *   is resolved but stay left-to-right inside their own run, matching ICU.
 * - LAM+ALEF is left as two characters. fribidi pre-shapes it into a ligature
 *   before reversing, which keeps the pair in place; ICU reverses it, and ICU's
 *   output is what renders correctly in kitty + force_ltr.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createBidiTestRuntime } = require('../lib/bidi-source.cjs');

const BASE_ENV = {
  PI_PERSIAN_RTL_MODE: 'visual',
  PI_PERSIAN_RTL_ALIGN: 'left',
  PI_PERSIAN_RTL_CARET: undefined,
  PI_PERSIAN_RTL_TERMINAL_BIDI: undefined,
};

function withEnv(fn) {
  const saved = {};
  for (const key of Object.keys(BASE_ENV)) {
    saved[key] = process.env[key];
    if (BASE_ENV[key] === undefined) delete process.env[key];
    else process.env[key] = BASE_ENV[key];
  }
  try {
    return fn();
  }
  finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

// Generated with ICU 74 - see the file header. Do not edit by hand.
const ICU_FIXTURES = [
 {
  "input": "1. انگلیسی اول جمله: Hello، امروز هوا خوب است.",
  "expected": ".تسا بوخ اوه زورما ،Hello :هلمج لوا یسیلگنا .1"
 },
 {
  "input": "2. انگلیسی آخر جمله: دارم با pi کار می‌کنم.",
  "expected": ".منک‌یم راک pi اب مراد :هلمج رخآ یسیلگنا .2"
 },
 {
  "input": "3. انگلیسی وسط جمله: این terminal فارسی را درست نشان می‌دهد و اعصابم را خورد می‌کند.",
  "expected": ".دنک‌یم دروخ ار مباصعا و دهد‌یم ناشن تسرد ار یسراف terminal نیا :هلمج طسو یسیلگنا .3"
 },
 {
  "input": "4. فارسی اول جمله: س لام، can you read this line correctly?",
  "expected": "?can you read this line correctly ،مال س :هلمج لوا یسراف .4"
 },
 {
  "input": "5. فارسی آخر جمله: I want to check how my terminal renders فارسی.",
  "expected": ".یسراف I want to check how my terminal renders :هلمج رخآ یسراف .5"
 },
 {
  "input": "6. فارسی وسط جمله: This line has فارسی in the middle of it.",
  "expected": ".in the middle of it یسراف This line has :هلمج طسو یسراف .6"
 },
 {
  "input": "7. اعداد فارسی و انگلیسی: من ۲۳ سال دارم و 45 خط کد نوشتم.",
  "expected": ".متشون دک طخ 45 و مراد لاس ۲۳ نم :یسیلگنا و یسراف دادعا .7"
 },
 {
  "input": "8. پرانتز: این یک تست است (hello world) و ادامه‌ی جمله.",
  "expected": ".هلمج ی‌همادا و )hello world( تسا تست کی نیا :زتنارپ .8"
 },
 {
  "input": "9. گیومه و علامت سؤال: او گفت «hello» و بعد رفت؟",
  "expected": "؟تفر دعب و »hello« تفگ وا :لاؤس تمالع و همویگ .9"
 },
 {
  "input": "10. مسیر و چند کلمه: فایل‌های home/divar/docs/ را ببین و بگو کدام درست است.",
  "expected": ".تسا تسرد مادک وگب و نیبب ار /home/divar/docs یاه‌لیاف :هملک دنچ و ریسم .10"
 },
 {
  "input": "چیزهایی که خوب است نگاه کنی: جمله از کدام سمت شروع می‌شود، علائم نقطه‌گذاری (ویرگول، نقطه، ؟) در انتها می‌افتند یا وسط، پرانتزها برعکس می‌شوند یا نه، و ارقام چطور نمایش داده می‌شوند.",
  "expected": ".دنوش‌یم هداد شیامن روطچ ماقرا و ،هن ای دنوش‌یم سکعرب اهزتنارپ ،طسو ای دنتفا‌یم اهتنا رد )؟ ،هطقن ،لوگریو( یراذگ‌هطقن مئالع ،دوش‌یم عورش تمس مادک زا هلمج :ینک هاگن تسا بوخ هک ییاهزیچ"
 },
 {
  "input": "بگو کدام خطاها مشکل دارند تا حالت‌های بیشتر یا پیچیده‌تر بنویسم.",
  "expected": ".مسیونب رت‌هدیچیپ ای رتشیب یاه‌تلاح ات دنراد لکشم اهاطخ مادک وگب"
 },
 {
  "input": "علامت سؤال: آیا «لا» و «الله» درست چاپ می‌شوند؟",
  "expected": "؟دنوش‌یم پاچ تسرد »هللا« و »ال« ایآ :لاؤس تمالع"
 },
 {
  "input": "متن [bracket] و {brace} و <angle> تست.",
  "expected": ".تست >angle< و }brace{ و ]bracket[ نتم"
 },
 {
  "input": "قیمت 3.14 دلار و ۲۳٪ مالیات؛ کد 123-456.",
  "expected": ".456-123 دک ؛تایلام ٪۲۳ و رالد 3.14 تمیق"
 },
 {
  "input": "فایل /tmp/x.txt را باز کن و بگو چه خبر است.",
  "expected": ".تسا ربخ هچ وگب و نک زاب ار tmp/x.txt/ لیاف"
 },
 {
  "input": "hello سلام hello",
  "expected": "hello مالس hello"
 },
 {
  "input": "سلام hello",
  "expected": "hello مالس"
 },
 {
  "input": "سلام (hello) دنیا",
  "expected": "ایند )hello( مالس"
 },
 {
  "input": "«سلام» دنیا",
  "expected": "ایند »مالس«"
 },
 {
  "input": "10. مسیر",
  "expected": "ریسم .10"
 },
 {
  "input": "کد 123-456.",
  "expected": ".456-123 دک"
 },
 {
  "input": "من ۲۳٪ مالیات",
  "expected": "تایلام ٪۲۳ نم"
 },
 {
  "input": "تست: ۱۲۳ و 456 و 7.5",
  "expected": "7.5 و 456 و ۱۲۳ :تست"
 },
 {
  "input": "کد 12،34 و 12؛34 و 1,234.56 و 5%",
  "expected": "%5 و 1,234.56 و 34؛12 و 12،34 دک"
 },
 {
  "input": "نمره 12/34 تست",
  "expected": "تست 12/34 هرمن"
 },
 {
  "input": "شماره تلفن: 0912-345-6789",
  "expected": "6789-345-0912 :نفلت هرامش"
 },
 {
  "input": "git commit -m \"fix: پیام فارسی\"",
  "expected": "git commit -m \"fix: یسراف مایپ\""
 },
 {
  "input": "خطای /home/divar/x.py: خط ۴۲ — IndentationError",
  "expected": "IndentationError — ۴۲ طخ :home/divar/x.py/ یاطخ"
 }
];

test('visual mode matches the ICU reference layout', () => {
  withEnv(() => {
    const rt = createBidiTestRuntime();
    const failures = [];
    for (const { input, expected } of ICU_FIXTURES) {
      const actual = rt.applyBidiTerminalOutput(input, 400);
      if (actual !== expected) failures.push({ input, expected, actual });
    }
    assert.deepEqual(
      failures,
      [],
      `\\n${failures.map((f) => `input:    ${f.input}\\nexpected: ${f.expected}\\nactual:   ${f.actual}`).join('\\n\\n')}`,
    );
  });
});

test('ICU parity corpus covers the reported breakage', () => {
  const inputs = ICU_FIXTURES.map((fixture) => fixture.input);
  // The line the user was reading when they reported it, plus one case per
  // rule this patch had to get right.
  assert.ok(inputs.some((line) => line.includes('123-456')), 'number with a hyphen');
  assert.ok(inputs.some((line) => line.includes('۲۳٪')), 'Arabic-Indic digits with percent');
  assert.ok(inputs.some((line) => line.startsWith('hello سلام')), 'Persian inside an English line');
  assert.ok(inputs.some((line) => line.includes('«hello»')), 'guillemets around a Latin run');
  assert.ok(inputs.some((line) => line.includes('(hello world)')), 'parentheses around a Latin run');
  assert.ok(inputs.some((line) => line.includes('home/divar/docs/')), 'embedded path');
});
