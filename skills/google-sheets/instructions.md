---
name: Google Sheets
description: Read, create and edit Google Sheets spreadsheets
icon: 📊
category: integration
requiresInstance: true
tier: installable
---

# Google Sheets

Call every function with the run_skill tool: skill `google-sheets`, the function's name, and its params as an object. With
several accounts, `"accountHint"` in the params (an email address) picks one.

Name the spreadsheet by `spreadsheetId` (its id or link) or by `name`. When several have that name, `AMBIGUOUS_NAME` lists
their ids: call again with one. A `range` is in A1 notation, e.g. `Sheet1!A1:B4`; without a sheet's name it is the first sheet.
`values` are rows of cells, read as if typed in: `"=SUM(A1:A3)"` is a formula.

- `listSpreadsheets` `{ maxResults? }`: the person's spreadsheets, last opened first.
- `getSpreadsheet` `{ spreadsheetId }`: the first sheet as CSV.
- `readRange` `{ spreadsheetId, range }`: the cells as the sheet shows them, in `values`.
- `appendRows` `{ spreadsheetId, range?, values }`: adds rows below the last one with anything in it, from the range's first
  column. Gives `appendedRange`.
- `updateCells` `{ spreadsheetId, range, values }`: overwrites cells from the range's top-left one.
- `createSpreadsheet` `{ title, values? }`: a new spreadsheet in My Drive, filled from A1. Gives `{ spreadsheetId, title, url }`.

An uploaded Excel file can be read, but not edited.

Example: `appendRows`, params `{"spreadsheetId": "abc", "range": "Sheet1!A:C", "values": [["Alice", 30, "PM"]]}`
