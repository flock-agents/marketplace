// Work that outlives the request or run that started it holds the app busy, so a sleeping Flock never freezes it
// mid-way (flock.holdBusy). index.ts hands the SDK's hold in; until then (tests) a hold does nothing.
let hold: () => () => void = () => () => {};

export function useBusyHold(fn: () => () => void): void { hold = fn; }

/** Holds the app busy until the returned release is called. */
export const holdBusy = (): (() => void) => hold();
