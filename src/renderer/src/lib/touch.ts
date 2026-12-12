// True on a touch screen without a mouse, like a phone. A tap there has no double-click or right-click to stand in
// for, so a tap on a song plays it and its menu opens from the ⋯ button.
export const touchScreen = (): boolean => window.matchMedia('(hover: none)').matches

// How to open a song's menu, for hints like "Right-click a song and choose Play next".
export const songMenuHint = (): string => (touchScreen() ? 'Tap ⋯ on' : 'Right-click')
