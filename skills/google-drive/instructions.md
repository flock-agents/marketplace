---
name: Google Drive
description: List, search, read, download, upload and organise Google Drive files
icon: 📁
category: integration
requiresInstance: true
tier: installable
---

# Google Drive

Call every function with the run_skill tool: skill `google-drive`, the function's name, and its params as an object. With
several accounts, `"accountHint"` in the params (an email address) picks one.

A `fileId`, `folderId` or `parentId` is an id or the file's link.

## Finding and reading

- `searchFiles` `{ query, maxResults? }`: files whose name or text has these plain words, e.g. `"Grant Spend Monitor"`;
  `A OR B` looks for each. Gives `files: [{ id, name, kind, mimeType, url }]`. An `id` also works as google-sheets'
  `spreadsheetId` and google-docs' `documentId`.
- `listFiles` `{ folderId?, maxResults? }`: what is in a folder, or in My Drive.
- `getFile` `{ fileId }` or `{ name }`: a file's text, a spreadsheet's as CSV.
- `downloadFile` `{ fileId }` or `{ name }`: saves the file into your `downloads/` folder and gives its `path`. Docs, Sheets
  and Slides are saved as .docx, .xlsx and .pptx.

When several files have the `name`, `AMBIGUOUS_NAME` lists their ids: call again with one.

## Changing

- `createFolder` `{ name, parentId? }`
- `uploadFile` `{ path, name?, parentId? }`: a file on disk, up to 24 MB.
- `renameFile` `{ fileId, newName }`
- `moveFile` `{ fileId, folderId }`
- `trashFile` `{ fileId }`: to the bin, where its person can bring it back.

Each gives `{ ok, fileId, name, kind, url }`. Without `parentId` the new file goes in My Drive.

Renaming, moving and binning work only on files and folders Flock made, and `parentId` and `folderId` are folders Flock made.
The person changes anything else in Drive themselves.
