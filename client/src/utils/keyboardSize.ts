// The WebView keeps its size on both native platforms. Remember only the space
// above the safe area, independently for portrait and landscape, for this session.
const heights = new Map<boolean, number>();
const landscape = () => window.innerWidth > window.innerHeight;

export function rememberKeyboardInset(px: number) {
  if (px > 0 && px < window.innerHeight) heights.set(landscape(), px);
}

export function lastKeyboardInset() {
  return heights.get(landscape());
}
