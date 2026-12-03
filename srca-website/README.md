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

With the integrated server, contact inquiries are stored in PostgreSQL and opted-in contacts can receive approved newsletters within the recipient allowlist. Giving uses Stripe sandbox Checkout. Public impact consists of aggregate approved reporting and separately labeled historical figures. Business and report details stay in the staff portal.
