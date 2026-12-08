import type { AiglueApi } from "./api";
import { HttpAiglueApi } from "./http-api";
import { localApi, type LocalAiglueApi } from "./local-api";

/**
 * Which backend the app talks to, chosen when it is built:
 *
 * - `NEXT_PUBLIC_AIGLUE_API_URL` unset, empty or `local`: the local mock, with everything kept in
 *   this browser.
 * - Otherwise the base URL of the API, up to and including `/api`: a path such as `/aiglue/api`
 *   (the app's own prefix on Dash Enterprise) or a full `https://` address.
 *
 * Next.js writes the value into the build, so changing it needs a rebuild or a dev-server restart.
 */

export type BackendSetting = { kind: "local" } | { kind: "http"; baseUrl: string };

export function backendSetting(value: string | undefined): BackendSetting {
  const v = (value ?? "").trim();
  if (v === "" || v === "local") return { kind: "local" };
  if (!/^(\/|https?:\/\/)/.test(v)) throw new Error(`NEXT_PUBLIC_AIGLUE_API_URL must be "local", a path starting with /, or an http(s) address; got "${v}".`);
  return { kind: "http", baseUrl: v.replace(/\/+$/, "") };
}

export const backend: BackendSetting = backendSetting(process.env.NEXT_PUBLIC_AIGLUE_API_URL);

let http: HttpAiglueApi | null = null;

/** The API the screens use. */
export function appApi(): AiglueApi {
  if (backend.kind === "local") return localApi();
  http ??= new HttpAiglueApi({ baseUrl: backend.baseUrl });
  return http;
}

/** The local mock, for what only it can do (backups, examples, simulated sheets); null on a real backend. */
export function localBackend(): LocalAiglueApi | null {
  return backend.kind === "local" ? localApi() : null;
}
