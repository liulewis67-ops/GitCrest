// Ambient type declarations for the NSH runtime (`nsh`, `nsh/base`) used by `nsh-app`.
// Keeps `tsc --noEmit -p nsh-app/tsconfig.json` strict without leaking `any` into app stores or bridges.

declare function Each<T>(props: {
  of: readonly T[];
  key: (item: T) => string;
  children: (item: () => T, index: () => number) => unknown;
}): unknown;

declare module "nsh/jsx-runtime" {
  export namespace JSX {
    type Element = unknown;
    interface ElementChildrenAttribute {
      children: {};
    }
    interface IntrinsicElements {
      [elemName: string]: Record<string, unknown>;
    }
  }
  export function jsx(type: unknown, props: Record<string, unknown>, key?: unknown): JSX.Element;
  export function jsxs(type: unknown, props: Record<string, unknown>, key?: unknown): JSX.Element;
  export const Fragment: (props: { children?: unknown }) => JSX.Element;
}

declare module "nsh" {
  export type Accessor<T> = () => T;

  export interface Signal<T> {
    (): T;
    set(value: T | ((prev: T) => T)): void;
    peek?(): T;
  }

  export function signal<T>(initial: T): Signal<T>;
  export function computed<T>(fn: () => T): Accessor<T>;
  export function effect(fn: () => void | (() => void)): () => void;
  export function untracked<T>(fn: () => T): T;
  export function reduceMotion(): boolean;
  export function mount(root: () => unknown): void;

  export interface NshHost {
    readonly params?: Record<string, unknown>;
    on<T = unknown>(event: string, listener: (payload: T) => void): () => void;
    emit?(event: string, payload?: unknown): void;
  }
  export const host: NshHost;

  export interface KeymapBindOptions {
    when?: "always" | "notEditing" | string;
  }
  export interface NshKeymap {
    bind(stroke: string, handler: () => void, options?: KeymapBindOptions): () => void;
  }
  export const keymap: NshKeymap;

  export type StyleValue = Record<string, string | number | undefined>;
  export function createMotion(options: { enter: "fadeIn"; duration: number }): { style: StyleValue };
  export type Children = unknown;
  export type MaybeReactive<T> = T | (() => T);

  export interface BaseViewProps {
    id?: string;
    class?: MaybeReactive<string>;
    style?: MaybeReactive<StyleValue>;
    children?: Children;
    onPress?: (event?: any) => void;
    onDoublePress?: (event?: any) => void;
    onContextMenu?: (event?: any) => void;
    onMouseEnter?: (event?: any) => void;
    onMouseLeave?: (event?: any) => void;
    onHover?: (hovered: boolean) => void;
    onLayout?: (event: any) => void;
    onFileDrop?: (payload: any) => void;
    onFileDragOver?: (payload: any) => void;
    onFileDragLeave?: (payload: any) => void;
    dragWindow?: boolean;
    [key: string]: unknown;
  }

  export interface ScrollProps extends BaseViewProps {
    horizontal?: boolean;
    smoothWheel?: boolean;
    onScroll?: (event: any) => void;
  }

  export interface TextProps {
    class?: MaybeReactive<string>;
    style?: MaybeReactive<StyleValue>;
    numberOfLines?: number;
    selectable?: boolean;
    children?: Children;
    [key: string]: unknown;
  }

  export interface ImageProps {
    src: MaybeReactive<string>;
    resizeMode?: "contain" | "cover" | "stretch" | "center";
    tintColor?: MaybeReactive<string>;
    class?: MaybeReactive<string>;
    style?: MaybeReactive<StyleValue>;
    [key: string]: unknown;
  }

  export type NshElement = unknown;

  export function View(props: BaseViewProps): NshElement;
  export function Scroll(props: ScrollProps): NshElement;
  export function Text(props: TextProps): NshElement;
  export function Image(props: ImageProps): NshElement;

  export type NativeEventProps<E extends Record<string, unknown>> = {
    [K in keyof E as K extends string ? `on${Capitalize<K>}` : never]?: (payload: E[K]) => void;
  };

  export interface NativeComponentOptions<P, E> {
    props?: readonly (keyof P & string)[];
    events?: readonly (keyof E & string)[];
  }

  export function nativeModule<T extends Record<string, unknown>>(name: string): T;
  export function nativeComponent<
    P extends Record<string, unknown>,
    E extends Record<string, unknown> = Record<string, never>,
  >(
    name: string,
    options?: NativeComponentOptions<P, E>,
  ): (
    props: P &
      NativeEventProps<E> & {
        class?: MaybeReactive<string>;
        style?: MaybeReactive<StyleValue>;
      },
  ) => NshElement;
}

declare module "nsh/base" {
  import type { Children, MaybeReactive, StyleValue } from "nsh";

  export interface InputProps {
    value?: MaybeReactive<string>;
    defaultValue?: string;
    placeholder?: MaybeReactive<string>;
    class?: MaybeReactive<string>;
    style?: MaybeReactive<StyleValue>;
    autoFocus?: boolean;
    disabled?: MaybeReactive<boolean>;
    multiline?: boolean;
    password?: boolean;
    secureTextEntry?: boolean;
    rows?: number;
    onChange?: (event: { value: string }) => void;
    onSubmit?: (event?: { value: string }) => void;
    onBlur?: () => void;
    onFocus?: () => void;
    onKeyDown?: (event: any) => void;
    [key: string]: unknown;
  }

  export interface TooltipProps {
    text?: MaybeReactive<string>;
    content?: MaybeReactive<string>;
    children?: Children;
    [key: string]: unknown;
  }

  export interface ResizablePanelGroupProps {
    direction?: "horizontal" | "vertical";
    class?: MaybeReactive<string>;
    style?: MaybeReactive<StyleValue>;
    onLayout?: (sizes: number[]) => void;
    children?: Children;
    [key: string]: unknown;
  }

  export interface ResizablePanelProps {
    id?: string;
    defaultSize?: number;
    minSize?: number;
    maxSize?: number;
    collapsible?: boolean;
    class?: MaybeReactive<string>;
    style?: MaybeReactive<StyleValue>;
    children?: Children;
    [key: string]: unknown;
  }

  export function Input(props: InputProps): unknown;
  export function Tooltip(props: TooltipProps): unknown;
  export function ResizablePanelGroup(props: ResizablePanelGroupProps): unknown;
  export function ResizablePanel(props: ResizablePanelProps): unknown;
}
