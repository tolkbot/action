# TolkBot Validate

By [TolkBot](https://tolkbot.ai), AI translation for the i18n files in a GitHub repository.

A GitHub Action that checks your i18n locale files and fails the build when a translation is broken: a dropped placeholder like `{{count}}`, a file that doesn't parse, or a locale with no base to compare against. Missing keys, empty values, incomplete plurals, untranslated text and whitespace or punctuation the base string lacks are reported as warnings, and fail the build with `strict: true`.

It runs [`tolkbot validate`](https://docs.tolkbot.ai/docs/cli-validating) on the runner. It needs no account, no token and no network beyond downloading the CLI from npm, so it works in any repository, whether or not it uses TolkBot.

## Usage

```yaml
name: Translations
on: pull_request
jobs:
    validate:
        runs-on: ubuntu-latest
        steps:
            - uses: actions/checkout@v4
            - uses: tolkbot/action@v1
```

Each finding becomes an annotation on the line that declares the key, and the job summary lists every finding in a table. GitHub shows at most ten error and ten warning annotations per step, so the summary is where a long report is read.

```
Error: "cart.items" in "nb": "{{count}}" is missing from the translation (relative to "en").
    locales/nb.json, line 4
```

## Inputs

| Input               | Default  | Description                                                                                                                     |
| ------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `working-directory` | `.`      | Where to validate from: the directory holding `tolkbot.json` if the project has one, otherwise one your locale files are under. |
| `strict`            | `false`  | Fail on warnings too, not only on errors.                                                                                       |
| `version`           | `0.19.0` | The `tolkbot` CLI version to run. Pinned, so a new CLI release never changes what your build checks without a commit.           |

## Outputs

| Output     | Description                   |
| ---------- | ----------------------------- |
| `valid`    | `true` when the files passed. |
| `errors`   | The number of errors.         |
| `warnings` | The number of warnings.       |

## Which files it checks

With a `tolkbot.json` that pins a file pattern, exactly the files that pattern matches. Without one, the files a scan of `working-directory` finds in the usual places (`messages/`, `locales/`, `i18n/`, `public/locales/`). In a monorepo, set `working-directory` to the app whose files you want checked, so the scan doesn't pick up test fixtures elsewhere:

```yaml
- uses: tolkbot/action@v1
  with:
      working-directory: apps/web
      strict: true
```

## Requirements

The CLI needs Node.js 22.22 or newer. If the runner's Node is older, the action installs Node 24 with `actions/setup-node`, and the steps after it run on that version. A newer Node is left as it is.

## Telemetry

The CLI sends an anonymous event saying the command ran, with counts only: never file names, keys or strings. Set `DO_NOT_TRACK: 1` or `TOLKBOT_TELEMETRY: 0` in the step's `env` to turn it off.

## Without the action

The action is a wrapper around one command. A plain step does the same check without annotations:

```yaml
- run: npx tolkbot@0.19.0 validate
```
