// SpinnerMode used to live in src/components/Spinner/types.ts, which this
// snapshot does not ship. The headless CLI never renders a spinner, so the
// mode only travels through tool/message plumbing.
export type SpinnerMode = string
