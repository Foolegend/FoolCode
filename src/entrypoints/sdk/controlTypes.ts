/**
 * SDK control-protocol message types.
 *
 * Missing from the snapshot. The surviving call sites pass these around as
 * opaque envelopes, so they are reconstructed permissively here — type-only,
 * no runtime cost.
 */
export type StdinMessage = any
export type StdoutMessage = any
export type SDKControlRequest = any
export type SDKControlResponse = any
export type SDKControlInitializeRequest = any
export type SDKControlInitializeResponse = any
export type SDKControlMcpSetServersResponse = any
export type SDKControlReloadPluginsResponse = any
