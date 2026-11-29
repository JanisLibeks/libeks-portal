// Cloudflare Pages Function: handles every request to /api/* on libeks.eu.
// Logic lives in lib/apiProxy.ts (unit-tested).
import { proxy, type ProxyEnv } from '../../lib/apiProxy';

export const onRequest = (context: { request: Request; env: ProxyEnv }): Promise<Response> =>
  proxy(context.request, context.env);
