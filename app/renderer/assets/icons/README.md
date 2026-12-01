# Bundled icons

The icons in the app's chrome are drawn from Codicons. Their path data is vendored in
`app/renderer/icons.tsx`; no icon package is installed and no icon is fetched at runtime.

## Codicons

- Credit: Codicons, by Microsoft and contributors. Package `@vscode/codicons` 0.0.46-24.
- Source: <https://github.com/microsoft/vscode-codicons>
- License: Creative Commons Attribution 4.0 International (CC BY 4.0),
  <https://creativecommons.org/licenses/by/4.0/>, copied unchanged as `LICENSE-codicons-CC-BY-4.0.txt`
  from the package's `LICENSE`.
- Icons used, by Codicons name (`src/icons/<name>.svg`): `menu`, `layout-sidebar-left-off`,
  `layout-sidebar-left`, `chevron-right`, `chevron-down`, `refresh`, `ellipsis`, `close`, `check`,
  `settings-gear`, `arrow-left`, `info`, `circle-filled`, `link-external`, `split-horizontal`, `arrow-up`,
  `arrow-down`, `arrow-small-up`, `arrow-small-down`, `error`, `symbol-string`, `symbol-numeric`,
  `calendar`, `symbol-boolean`, `link`, `warning`, `folder`, `markdown`, `file-text`, `output`, `table`,
  `json`, `list-tree`, `copy`.

## Changes

- Each icon is shipped as its SVG path data only, drawn in the current text colour, and shown at 16 px
  (`circle-filled` at 8 px). The two sort arrows are also embedded as CSS mask images in
  `app/renderer/grid.css`.
- The mark for JSON Lines files (`json-lines` in `icons.tsx`) is new. It is Codicons' `json` icon with
  three short dashes added between the braces.
