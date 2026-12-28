/**
 * The build id `buildStamp.plugin.ts` defines at build time, over the client
 * sources: the stale service-worker check compares it with the served `/build.txt`
 * to reload once when a stale cache left the page on old JS.
 */
declare const __STOAT_BUILD_ID__: string;
