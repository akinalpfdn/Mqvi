/** The desktop/web release version, set by vite.config.ts `define`; absent under vitest. */
declare const __APP_VERSION__: string;
/** Development-only mic trace is on (vite.config.ts, MIC_TRACE_FILE); absent under vitest. */
declare const __MIC_TRACE__: boolean;

/** Folder of the camera effect runtime inside the build, named after its contents (vite.config.ts). */
declare const __CAMERA_EFFECT_DIR__: string;
