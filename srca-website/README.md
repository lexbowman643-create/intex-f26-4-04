# SRCA public website starter

BYU Fall 2026 INTEX · Team 4-04 · Lexington, Daniel and Calvin

This is a standalone Node.js preview for Solomon Rise & Care Association. It includes Home, About, Get Involved, Updates, three sample articles, Contact, Privacy, and Terms. The layout draws on the reference's public page patterns, with original SRCA-oriented copy, colors, typography, and components.

## Open in VS Code

Open this folder with **File → Open Folder**, then run this in the integrated terminal with Node.js 20 or newer installed:

```sh
npm run dev
```

Open [localhost:3000](http://localhost:3000). No dependency install is needed. `npm start` runs without the file watcher and honors `PORT` when supplied by the host.

## Edit the starter

| File | Purpose |
| --- | --- |
| `content.mjs` | Program summaries, sample updates, and approved impact data |
| `server.mjs` | Routes, page markup, shared navigation, and forms |
| `public/site.css` | Theme, components, and responsive layouts |
| `public/site.js` | Mobile navigation and local form preview behavior |
| `public/coast.png` | AI-generated illustrative coastline. Replace with approved SRCA photography when available. |

Contact and newsletter forms demonstrate input and confirmation states locally. They send and store nothing. Giving links open a contact inquiry. Sample stories and legal text are drafts. The impact area displays an empty state until approved records are supplied. PostgreSQL, deployment, and payment integration are outside this starter.

## Bring this into the team repository

This starter has its own local Git history. To preserve the team repository history, clone the existing [team repository](https://github.com/lexbowman643-create/intex-f26-4-04), create a feature branch from its `main`, and copy the source files into that checkout. Skip this folder's `.git` directory and merge the README and `.gitignore` with the existing team versions. Push the feature branch and open a PR into `main` for teammate review.
