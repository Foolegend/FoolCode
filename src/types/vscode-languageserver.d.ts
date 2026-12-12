/**
 * Ambient declarations for the `vscode-languageserver-*` type packages.
 *
 * The snapshot trimmed type-only dependencies (see README "已知限制"), so
 * these modules cannot be resolved. Only a handful of symbols are imported,
 * and they are used purely as type annotations — declare them permissively
 * rather than pulling the packages back in.
 *
 * `Location` is an interface (not `any`) only because it also serves as a
 * generic constraint (`filterGitIgnoredLocations<T extends Location>`), and
 * a bare `any` alias would make `loc.uri` unresolvable.
 */
declare module 'vscode-languageserver-protocol' {
  export type InitializeParams = any
  export type InitializeResult = any
  export type ServerCapabilities = any
  export type PublishDiagnosticsParams = any
}

declare module 'vscode-languageserver-types' {
  export interface Location {
    uri: string
    range?: any
    [key: string]: any
  }
  export type CallHierarchyIncomingCall = any
  export type CallHierarchyItem = any
  export type CallHierarchyOutgoingCall = any
  export type DocumentSymbol = any
  export type Hover = any
  export type LocationLink = any
  export type MarkedString = any
  export type MarkupContent = any
  export type SymbolInformation = any
  export type SymbolKind = string
}
