# One tagged element, before and after issue #235

What the kit and izzy-ds wrote of the element tagged `alone` in the kit's own preview `fixture-names`
(`native/android/kit/src/test/fixtures/gallery-units`), whose touch target is too small. Test inputs; none was edited by hand.

- `before.json`: its rows (element 5 of window 1) in the result file of a JVM run by the kit of commit 5da6fbeb, the last one
  before the change. It has them by its class and number, `class:android.view.View#5`, beside its name.
- `after.json`: the same rows by the kit of the change, printed by the tag. The kit's test
  `aFindingSaysItsElementsOwnNameAndHowManyElementsHaveIt` holds the kit to that name.
- `baseline.json`: the entries that izzy-ds of commit 5da6fbeb wrote for the findings it made of `before.json`. `rendered.test.ts`
  gives the rows to its unit of `Button`, so that is the component and the configuration the entries name.
