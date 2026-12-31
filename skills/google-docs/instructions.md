---
name: Google Docs
description: Read, create and edit Google Docs documents
icon: 📄
category: integration
requiresInstance: true
tier: installable
---

# Google Docs

Call every function with the run_skill tool: skill `google-docs`, the function's name, and its params as an object. With
several accounts, `"accountHint"` in the params (an email address) picks one.

Name the document by `documentId` (its id or link) or by `name`. When several have that name, `AMBIGUOUS_NAME` lists their
ids: call again with one.

- `listDocuments` `{ maxResults? }`: the person's documents, last opened first.
- `getDocument` `{ documentId }`: its text. An uploaded Word file can be read too, but not edited.
- `appendText` `{ documentId, text }`: adds to the end. Start `text` with a newline for a new line.
- `insertText` `{ documentId, text }`: adds at the very beginning.
- `replaceText` `{ documentId, find, replace }`: replaces every occurrence of `find`, ignoring case, within a paragraph. Use it
  for a change in the middle.
- `createDocument` `{ title, text? }`: a new document in My Drive. Gives `{ documentId, title, url }`.

Example: `appendText`, params `{"documentId": "abc", "text": "\nKickoff on Monday."}`
