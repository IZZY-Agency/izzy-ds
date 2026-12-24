# multi-brand: two brands and a high-contrast appearance on Compose (Plan 6 Task 23)

Every file here is a test input. It invents no product: `alpha` and `beta` are not real brands, and their colours were
chosen only so that a test can tell the captures apart by their pixels. The files that can hold no comment
(`.izzy-ds/config.json`, `tokens/contrast.json`) are test inputs too.

- `tokens/`: one surface and one text colour per brand and appearance (`light`, `dark`, `high-contrast`), six different
  surfaces in all; one typography token with a generic family, so `DsTheme { }` needs no fonts; one radius, one space.
- `.izzy-ds/config.json`: the Android output with explicit Material 3 maps, because the set does not carry every
  standard name; both brands are rendered (the option `brands` keeps its default).
- `android/`: an app as izzy-ds's install leaves it, with one component, `Swatch`, its `@DsMatrix` preview and its
  gallery entry. It has no kit copy, no built tokens and no Gradle wrapper: the test creates the first two with
  izzy-ds's own code and copies the wrapper from `examples/izzy/android`.

`test/integration/android/multi-brand.int.test.ts` copies it to a temp folder and runs it there
(`IZZY_DS_ANDROID_INTEGRATION=1`). It keeps no goldens.
