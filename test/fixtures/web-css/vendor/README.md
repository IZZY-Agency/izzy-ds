# vendor (test inputs)

Stand-ins for a third-party package that `src/vars.scss` (`@use 'bootstrap'`) and `src/vars.less`
(`@import (reference) 'bootstrap/less/variables.less'`) load through the fixture's `preprocessor.loadPaths`. They let
the compiled check (Plan 4 Task 4) compile both entries. None of it is real package code, and it is outside the
fixture's source globs, so the source-level rules never see its definitions.
