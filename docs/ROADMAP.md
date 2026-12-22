# Roadmap

This file is the plan of page-lifecycle-tracker. The Status page of the site reads it.

| ID | Item | Status | Summary |
| --- | --- | --- | --- |
| C1 | The conventions check in CI | in progress | CI starts `pnpm check:conventions`, the rules of `@mark1russell7/conventions`. The package has no console call. A new call fails at once, and each call fails from 2027-01-20. |
| C2 | The shared fake event target | later | The tests use `createFakeEventTarget` of `@mark1russell7/rigor-testkit/fakes` in place of the local copy (#82). |
| C3 | The API report in CI | in progress | The repository keeps the report of the public API in `packages/page-lifecycle-tracker/test/api/public-api.txt`. The scripts `build:package` and `check:api` compare it with the build. Next, `ci.yml` starts the two scripts. |
| C4 | Playwright from the shared action in CI | in progress | The browser tests of the site have their own config and the script `test:browser`. The script `test:unit` starts the tests that need no browser. Next, a job of `ci.yml` starts `test:browser` with the action `setup-playwright`, and the exception of the rule `playwright-install` goes. |
| C5 | Typed keys of the CSS modules | done | Each CSS module of the site has a declaration with its class names, so a wrong class name is a type error. The test `packages/site/src/styles/css-modules.test.ts` writes the declarations, and it fails when one is not current. The site tsconfig has no override of `noPropertyAccessFromIndexSignature`, and the exception of the rule `cue-preset` is gone. |
| L1 | The live mark of each load | done | The entry `page-lifecycle-tracker/live-mark` keeps a mark of each load in `localStorage`. The next load finds the marks of a crash, a discard or a hang. A Web Lock of each load tells if the load is alive. |
| L2 | A browser test of the Web Lock and the back/forward cache | later | A Playwright test in CI examines if a held Web Lock stops the back/forward cache or the freeze of a tab in Chrome. Until then, a load releases its lock at a `pagehide` with `persisted`. |
