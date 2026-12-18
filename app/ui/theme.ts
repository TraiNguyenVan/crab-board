import { createContext, useContext } from "react";
import type { Theme } from "../types";

/**
 * Portaled UI (menus, dialogs, toasts) renders outside the element that carries `.dark`,
 * so components that portal read the theme from here and put `.dark` on their own root.
 * TopRight, BoardGone and ToastProvider provide it. Putting `.dark` on <html> works too.
 */
export const ThemeContext = createContext<Theme | undefined>(undefined);

export const useThemeClass = (): string => (useContext(ThemeContext) === "dark" ? "dark" : "");
