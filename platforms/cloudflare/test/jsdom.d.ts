// Minimal jsdom surface for the Settings UI behavior test. The repository
// does not depend on @types/jsdom (or @types/node), and the test drives
// untyped browser code, so the pieces it touches are declared loosely here.

declare module "jsdom" {
  export interface JsdomWindow {
    document: any;
    Event: any;
    Element: { prototype: any };
    localStorage: any;
    fetch: any;
    confirm(message?: string): boolean;
    matchMedia(query: string): any;
    eval(code: string): void;
    setTimeout(handler: () => void, timeout?: number): number;
    clearTimeout(handle: number): void;
    close(): void;
    [key: string]: any;
  }

  export class JSDOM {
    constructor(html?: string, options?: Record<string, unknown>);
    readonly window: JsdomWindow;
  }
}
