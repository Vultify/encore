// True on a screen that can be touched, like a phone. Some phones say they can hover, as if a stylus were a mouse, so
// a touch pointer of any kind counts too. These screens always show the ⋯ button, since there's no right-click.
export const touchScreen = (): boolean => window.matchMedia('(hover: none), (any-pointer: coarse)').matches

// Whether a press came from a finger or a pen rather than a mouse. A tap has no double-click or right-click to stand
// in for, so a tap on a song plays it and its menu opens from the ⋯ button.
export const isTap = (pointerType: string): boolean => pointerType === 'touch' || pointerType === 'pen'

// How to open a song's menu, for hints like "Right-click a song and choose Play next".
export const songMenuHint = (): string => (touchScreen() ? 'Tap ⋯ on' : 'Right-click')
