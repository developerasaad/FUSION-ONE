/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The backend origin every API request uses (validated centrally). */
  readonly VITE_API_BASE_URL: string | undefined
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
