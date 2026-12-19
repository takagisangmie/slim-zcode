/* eslint-disable @typescript-eslint/no-explicit-any */
export type ViewportSize = { width: number; height: number };
export type Dialog = any;
export type Locator = any;
export type Browser = any;
export type ChromiumBrowser = any;
export type BrowserContextOptions = Record<string, any>;

export interface ElementHandle<T = Node> {
  evaluate<R>(fn: (element: T) => R): Promise<R>;
  evaluate<R, Arg>(fn: (element: T, arg: Arg) => R, arg: Arg): Promise<R>;
  [key: string]: any;
}

export interface Page {
  evaluate<R>(fn: () => R): Promise<R>;
  evaluate<R, Arg>(fn: (arg: Arg) => R, arg: Arg): Promise<R>;
  evaluate<R>(expression: string, arg?: any): Promise<R>;
  on(event: "dialog", listener: (dialog: Dialog) => void): any;
  on(event: string, listener: (...args: any[]) => void): any;
  [key: string]: any;
}

export interface BrowserContext {
  pages(): Page[];
  on(event: "page", listener: (page: Page) => void): any;
  on(event: string, listener: (...args: any[]) => void): any;
  [key: string]: any;
}

export interface BrowserType<T = Browser> {
  executablePath(): string;
  launch(options?: Record<string, any>): Promise<T>;
  connectOverCDP?(endpointURL: string, options?: Record<string, any>): Promise<T>;
}
