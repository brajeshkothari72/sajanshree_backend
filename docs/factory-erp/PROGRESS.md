# Factory ERP - Progress

Plan: `docs/factory-erp-implementation-plan.md`. Read the plan and this file at the start of every session.
Repos: backend `sajanshree_backend` (this one), frontend `sajan_shree_frontend`.
Last updated: 2026-12-05. **Current state: Phase 0 built, waiting for the owner. Phase 1 not started.**

## Checklist (from plan section 10)

### Phase 0 - Foundations and safety
- [x] 1. Close the open-registration hole (owner approved: Admin-only + frontend page removed)
- [x] 2. Stop returning the password hash from login
- [x] 3. `User.factoryRole`, `requireFactoryRole`, `FACTORY_ENABLED` gate, `FACTORY_JWT_SECRET` check, `asyncHandler`/`HttpError`, `Sequence`, `Settings`, `AuditLog`
- [x] 4. Pure helpers with tests: `money`, `length`, `week`, `codes`
- [~] 5. Dev database + `scripts/factory-seed-dev.js` with the DB-name guard (script + guard written and the guard tested; **no dev database exists yet, script never run**)
- [x] 6. Frontend `src/factory` skeleton, i18n + key-parity test, own API client, manifest, `sw.js`, self-hosted fonts, empty `/floor` `/me` `/factory` routes behind `VITE_FACTORY_ENABLED`

### Phase 1 - Cloth
- [ ] Supplier, ClothBill (+ Rolls), roll measure/finish/lookup, stock-by-shade, roll label data
- [ ] Device invite/claim + floor tiles/login
- [ ] Frontend: Suppliers, Bill form, Rolls, Stock, roll label print, Floor "ROLL INFO"

### Phase 2 - Styles and cutting
- [ ] Operation library, Style CRUD/copy/edit guards, cuts create/close (transaction, cloth rules), lot lookup/timeline, lot ticket, split/cancel
- [ ] Frontend: Operations, Style builder, Floor CUT, lot ticket print, Lots list/detail

### Phase 3 - Custody, wages, karigar app (the pilot)
- [ ] Person + photo + PIN, karigar devices, give/receive, undo, ledger, advances, deductions, statements, `/me/*`
- [ ] Frontend: GIVE/RECEIVE/WHERE-IS-IT, People, Wages, statement print, Karigar app, Board, Today

### Phase 4 - Press, pack, finished stock, orders
- [ ] Station receive, FinishedStock, allocate, order factory-status, where-is-order

### Phase 5 - Alerts and summaries
- [ ] Daily summary, alert lists, optional WhatsApp hooks (off), reports, audit viewer

## Phase 0 results (2026-12-05)

- Backend `npm test`: `tests 136 / pass 136 / fail 0` (53 are new, in `tests/factory*.test.js`).
- Frontend `npm test` (i18n parity): `tests 2 / pass 2 / fail 0`; verified it FAILS when a key is missing from `hi.js` (scratch copy).
- Frontend `npm run lint`: 12 problems (9 errors, 3 warnings); **all pre-existing** - HEAD has 13 (10 errors, 3 warnings). New code (`npx eslint src/factory public/sw.js`) is clean.
- Frontend `npm run build`: passes, flag off (default) and flag on.
- Real `server.js` booted three ways with `MONGO_URI` blanked and WhatsApp off (no database was touched): flag unset -> `/api/factory/admin/ping` 404; flag on without a secret -> 404 and a log line saying why; flag on with a valid separate secret -> 401 without a token, JSON 404 for unknown paths. Anonymous `POST /api/users/register` with `role: "Admin"` -> 401 in all three.
- Headless desktop Chrome against a flag-on build: `/floor` and `/me` open in Hindi with the toggle, switching to English works and survives a reload, buttons are 56 px tall, the self-hosted fonts load, the service worker activates, and both pages open with the network off (after being visited online once). With the flag off, `/floor` `/me` `/factory` `/register` render nothing and the login page has no Register link.

## Decisions log

| Date | Decision | Why |
|---|---|---|
| 2026-12-05 | Registration: `POST /api/users/register` needs `protect` + Admin; `role` optional, default Staff, anything but Admin/Staff is 400; frontend `/register` route, Login link, `Register.jsx` and `ApiService.register` deleted | Owner chose "Admin-only + remove page" when asked |
| 2026-12-05 | Login returns `user: { id, name, email, role, factoryRole? }` (`_id` is now `id`) | Plan 4.3-2; the frontend only reads name/email/role |
| 2026-12-05 | `User.password` has `select: false`; login uses `.select("+password")` | So no query can return the hash by accident; all other readers already used `.select("-password")` |
| 2026-12-05 | `userController` register/login no longer send the error object on 500 | The plan says new code must not leak; I was editing these two anyway |
| 2026-12-05 | Mongoose models are `FactorySequence/Settings/AuditLog` on collections `factory_sequences/settings/auditlogs` | Plan 5.5 wants it separable; `settings`/`sequences` are too generic to share a database |
| 2026-12-05 | `week.js` supports ISO Monday weeks only; `Settings.weekStartsOn` is an enum of `[1]` | Plan 7.5 fixes Monday-Sunday; a configurable start would be untested code |
| 2026-12-05 | `FACTORY_JWT_SECRET` must be 32+ chars and different from `JWT_SECRET`; if not, the router is NOT mounted and an error is logged (no `process.exit`) | Matches the repo's never-crash-loop convention and plan 5.2 |
| 2026-12-05 | Added `GET /api/factory/admin/ping` (owner/manager) | Phase 0 needed one route to exercise the gate; replace in Phase 1 |
| 2026-12-05 | Seed script reads `FACTORY_DEV_MONGO_URI`, never `MONGO_URI`; guard runs before AND after connecting; refuses if it equals `MONGO_URI` | A URI with no path silently selects the `test` database |
| 2026-12-05 | Two manifests (`manifest.webmanifest` -> `/floor`, `manifest-me.webmanifest` -> `/me`), linked at run time | One manifest has one `start_url`; a karigar's home-screen icon must open `/me`. `index.html` stays untouched (it belongs to the admin app) |
| 2026-12-05 | The service worker only handles `/floor` and `/me` navigations plus `/assets`, `/fonts`, manifests, icons; it is registered only from those pages | Must not interfere with the admin app or the API |
| 2026-12-05 | Fonts: DM Sans (latin) and Noto Sans Devanagari (devanagari subset), variable 400-800, downloaded from fonts.gstatic.com into `public/fonts` (no npm package) | Plan rule 0.1-4: fewest dependencies |
| 2026-12-05 | Line height 1.4 (English) / 1.8 (Hindi) on `.factory-root` | Plan says Devanagari needs "about 1.3" times more; interpreted as a multiplier |
| 2026-12-05 | Factory pages are `React.lazy` and their routes exist only when `VITE_FACTORY_ENABLED=true` | Keeps the admin app's main bundle and behaviour unchanged with the flag off |
| 2026-12-05 | The write queue (`offline/queue.js`) is not built yet | Phase 0 has no writes; build it with the first write (Phase 1/3) |
| 2026-12-05 | Added frontend `npm test` (i18n parity) and a frontend `.env.example` | Plan 9.1 and rule 0.1-5; no lifecycle scripts added |
| 2026-12-05 | PWA icons are generated placeholders (teal square, white F) | Owner has not supplied a logo for the app |

## Deviations from the plan

- `visual-explainer.html` is at `docs/visual-explainer.html`, not `docs/factory-erp/`. Left where it is (untracked, not mine to move).
- The frontend repo is `sajan_shree_frontend` directly, not a nested `sajan_shree_frontend/sajan_shree_frontend`.
- Plan 0.1-3 says `vite.config.js` is 220 bytes; the working file is 228 because Windows checks it out with CRLF (`core.autocrlf=true`). Its git hash equals the clean blob `7575138c...`, and it was not edited.
- The backend `.env` was not edited and no `WHATSAPP_ENABLED=false` was added to it (plan 0.1-2): nothing was ever run against it. Every server run used `MONGO_URI=` (blank) and `WHATSAPP_ENABLED=false` as environment overrides.
- Not fixed, because Phase 0 only lists fixes 4.3-1 and 4.3-2: every other controller still returns `{ message: "Server Error", error }`; `/api/orders` and `/api/users` are still mounted twice; `errorMiddleware` is unchanged. Browsers that logged in before this change still hold the old user object (with the hash) in `localStorage` until the next login.
- The production build emits the factory chunks even with the flag off; they are never requested because no route references them.

## Could not verify

- **Dev database:** none exists (no local `mongod`, no Atlas dev cluster). `scripts/factory-seed-dev.js` has never run; `Sequence.next` and `Settings.get` (atomic upserts) were only schema-tested. The owner needs to create a dev Atlas cluster or a database named `...dev...` and set `FACTORY_DEV_MONGO_URI`.
- `GET /api/factory/admin/ping` returning 200 for an owner/manager through the real `protect` needs a database user; only the 401/404 paths were run for real. The role logic itself is unit-tested.
- **No real phone:** PWA install prompt, home-screen icon, thumb comfort of the 56 px buttons, Hindi rendering on a cheap Android. Checked only in desktop headless Chrome.
- Offline: `/floor` and `/me` opened offline in the test, but `/me`'s own chunk was not in the service-worker cache (it probably came from the browser's HTTP cache). Only routes visited online at least twice are reliably available offline.
- Vercel: not deployed. Whether `sw.js` and the manifests are served as files (not rewritten to `/` by `vercel.json`) and with the right MIME type is unconfirmed.
- Hindi wording: all of `src/factory/i18n/hi.js` is an agent draft, **unreviewed**: `app.name`, `lang.label`, `lang.english`, `lang.hindi`, `floor.title`, `floor.soon`, `me.title`, `me.soon`, `factory.title`, `factory.soon` (including "लॉट" for lot).

## For the owner to decide next (plan section 13)

Before Phase 1: QR printer model and label size (#1), who has the dev database set up. Before Phase 3 UAT: which style and which 5-10 karigars for the pilot (#3). Hindi wording review (#18). App name (#17).
