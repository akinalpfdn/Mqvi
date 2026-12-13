import { createContext } from "react";

// The member drawer is portaled outside the server page. Previewing it must
// leave the page interactive until the finger commits the gesture.
export const MemberDrawerPull = createContext<(pixels: number) => void>(() => {});
