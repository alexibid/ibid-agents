# ibid-website

The author's public site, read like a book in four languages, and a showcase of Angular practice
that complements the CV. Static pages built from a content snapshot; the admin runs only locally.

| Field | Value |
| --- | --- |
| Path | `apps/ibid-website` |
| Nx project | `ibid-website` |
| Prefix | `website-` |
| Commit scope | `ibid-website` |
| Specialist | `agents/ibid-website-specialist.md` |
| Delivery | Static web on Firebase Hosting (site `ibid-website`, project `ibid-32cbe`) plus the contact Function |
| Discovery | `seo`: a public website, so every step reads `rules/discovery/seo.md` |

## Mandatory steps

| Step | When |
| --- | --- |
| `plan`, `author-tests`, `implement`, `build`, `lint`, `rule-checks`, `unit-tests`, `validate-tests`, `review`, `final-verification` | `always` |
| `browser-qa`, `ux-critique` | `ui` |
| `browser-qa` | `behaviour` |
| `seo-audit` | `always` |

The project has lint and test targets. Tests are written and validated only when the user asks
to move on to the commit. `accessibility`, `performance` and `journey` join `ui` once story S9 adds the
e2e target.

## Checks

| Step | Command |
| --- | --- |
| `lint` | `npx nx lint ibid-website` |
| `unit-tests` | `npx nx test ibid-website` |
| `build` | `npx nx build ibid-website` |

## SEO audit

What the `seo-audit` step reads after the build. A problem in the built pages blocks only when
the story changes one of the `page sources` or the hosting config; otherwise it is existing debt
and comes back as a warning.

| Field | Value |
| --- | --- |
| `pages` | `dist/ibid-website/browser` |
| `routes` | `dist/ibid-website/prerendered-routes.json` |
| `hosting` | `firebase.json` |
| `templates` | `apps/ibid-website/src/app` |
| `page sources` | `apps/ibid-website/src/index.html`, `apps/ibid-website/src/prerender-routes.txt`, `meta.service.ts`, `.routes.ts`, `.routes.server.ts`, `robots.txt`, `llms.txt`, `404.html`, `.webmanifest`, `firebase.json` |

## Content

- The site reads its content only from `src/content/content.snapshot.json`, through
  `SnapshotContentRepository`. Nothing in the site talks to a CMS, an API or a database.
- The snapshot changes only inside a story; the brief says why and which pages change.
- Routes come from the snapshot at bootstrap. Never rebuild `router.config` at runtime.

## Content pictures

- Sources live in `apps/ibid-website/public/images`, are WebP (not AVIF) and are never replaced
  without an approved comparison. A replacement shows the same screen, view, language and data.
- Every picture of the content, feature or gallery, exists as one file per device and density,
  named `<name>-<device>-<density>.webp`, with `device` `mobile` or `desktop` (feature pictures:
  `<name>-feature-<device>-<density>.webp`). A visitor downloads only the file of their device and
  density, never one of another device or density.
- Densities are `1x`, `1.75x`, `2x` and `3x`. There is no `4x`. The 1.75x file is named
  `<name>-1-75x.webp`, never with a dot; it exists so that a phone with density 1.75 (the Moto G Power
  in Lighthouse needs about 649 px for a 371 px slot) does not jump to the 2x file.
- The base width (1x) depends on the device and the kind of picture:

  | Kind | Base (1x) | 1.75x | 2x | 3x |
  | --- | --- | --- | --- | --- |
  | Mobile (feature and gallery) | 375 px | 656 px | 750 px | 1125 px |
  | Desktop feature | 750 px | 1313 px | 1500 px | 2250 px |
  | Desktop gallery | 403 px | 705 px | 806 px | 1209 px |

- A source is at least the 3x width of its base. A smaller source is enlarged with Upscayl, by the
  image editor, before the variants are made.
- Every generated file is WebP at the smallest size whose SSIM against the resized source is at
  least 0.95. Its width, size in KB and score are reported; a file below the floor is reported.
- Responsive images (`<picture>` / `<img srcset>`) and `<link rel="preload" as="image">` resource
  hints list the `1x`, `1.75x`, `2x` and `3x` files of the device they serve, so a `DPR: 3` viewport
  never loads or preloads a `1x` file.
- The first visible content picture of a page (above the fold) is preloaded in the `<head>` with the
  exact `imagesrcset`, `imagesizes` and `media` of its `<img>`, and the `<img>` has
  `fetchpriority="high"`, `loading="eager"` and `decoding="sync"`. Every other picture has
  `loading="lazy"`, no `fetchpriority` and no preload.
- The export writes smaller variants named `<source>-<width>x<height>.webp` and never rewrites one
  that exists: after a source is replaced under the same name, its old variants are outdated.

## Configurations

- `production` is the published build and `development` the local one. There is no separate
  admin build.
- The admin routes (`admin`, `admin/login`) work on the snapshot repository only: what they
  create, change or delete is never persisted.
- No credential enters any bundle, the admin password included.

## Showcase

- Layers under `src/app/`: `domain`, `application` (the `book`, `contact` and `admin` facades
  and state), `infrastructure` and `ui`. A facade never imports another facade.
- Each pattern (Signal Store behind a facade, DI tokens, host directives, OnPush, virtual
  scrolling) appears only where it solves a real problem, and nowhere else.
- No component extends another component.
- Mobile first: styles start at 375 px and grow with `min-width` queries.

## Contact

- The Firebase SDK and reCAPTCHA load only inside the `contact` domain, through dynamic import.
- The Function `sendContactMessage` lives in the Nx project `ibid-website-functions`, enforces
  App Check with single-use tokens, and reads the mailbox and SMTP password from Secret Manager.
- The mailbox address never appears in code, configuration, tests or issues.

## Shared code

- Until a later epic says otherwise, the site imports no workspace lib (`ibid-ui`, `services`,
  `utils`, `testing`). Native `button`, `input`, `select` and `dialog` are allowed here for now.
