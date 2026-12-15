declare module "*.jpg" {
  const src: string;
  export default src;
}

declare module "*.jpeg" {
  const src: string;
  export default src;
}

declare module "*.png" {
  const src: string;
  export default src;
}

declare module "*.svg" {
  const src: string;
  export default src;
}

interface ImportMetaEnv {
  readonly VITE_ALPHA_PLATFORM_BASE_URL?: string;
  readonly VITE_ALPHAGSM_CONTROLLER_BASE_URL?: string;
  readonly VITE_ALPHAGSM_CONTROLLER_ACCESS_TOKEN?: string;
  readonly VITE_ALPHAGSM_CONTROLLER_REFRESH_TOKEN?: string;
  readonly VITE_ALPHAGSM_CONTROLLER_BEARER_TOKEN?: string;
  readonly VITE_ALPHAGSM_API_BASE_URL?: string;
  readonly VITE_ALPHAGSM_API_BEARER_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
declare module "*.txt?raw" { const text: string; export default text; }

declare module "*.webp" { const src: string; export default src; }
