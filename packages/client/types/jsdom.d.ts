/**
 * Types for the jsdom package as it does not properly export its types, the
 * same way `solid-dnd-directive.d.ts` does for its package.
 *
 * Only the constructor and its window are declared: the Diagnostics panel
 * tests are the consumer, and they build one document per test and reach for
 * its `window`. This file may have to change if the upstream changes but does
 * not change its types.
 */
declare module "jsdom" {
  export class JSDOM {
    constructor(markup?: string);
    readonly window: Window & typeof globalThis;
  }
}
