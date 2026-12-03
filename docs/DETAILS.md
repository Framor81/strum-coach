# Strum Coach: details

## Hosting at franciscomoralespuente.com/strum

Production builds use the base path `/strum/` (set in `vite.config.ts`), so every asset URL in `dist/` starts with `/strum/`. The dev server still runs at the root.

1. Build:

   ```bash
   npm install
   npm run build
   ```

   `npm run build` copies MediaPipe's wasm into `public/mediapipe/wasm`, type-checks, and writes the site to `dist/`.

2. Copy the contents of `dist/` into the website repo's `public/strum/` folder, replacing whatever was there:

   ```bash
   rm -rf ../website/public/strum
   cp -R dist ../website/public/strum
   ```

   (Adjust `../website` to wherever the Next.js repo lives.)

3. Next.js serves `public/strum/index.html` at `/strum/index.html`, but not at `/strum` on its own. Add a rewrite in the website's `next.config`:

   ```js
   async rewrites() {
     return [{ source: '/strum', destination: '/strum/index.html' }];
   }
   ```

4. Mic and camera only work over https, which the site already has. If the site sets a `Permissions-Policy` header, it must allow `microphone` and `camera` for its own origin.

To check a build locally before copying it, run `npm run preview` and open http://localhost:4173/strum/.

Notes:

- `dist/` is about 38 MB, almost all of it MediaPipe's wasm. There are three builds of it (SIMD, no SIMD, module); a browser downloads only the one it needs, about 12 MB before compression.
- The hand-tracking model (about 8 MB) is not in `dist/`. The camera finger check downloads it from Google's model storage the first time it is turned on, and the browser caches it.
