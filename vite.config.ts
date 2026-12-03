import { defineConfig } from 'vite';

// Production builds are served from franciscomoralespuente.com/strum/, so every asset URL in
// dist/ starts with /strum/ (and `vite preview` serves dist/ there too). The dev server and tests
// keep running at the root.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/strum/' : '/',
}));
