/// <reference types="vite/client" />
import type { WardrobeDesktopApi } from "../../electron/types";

declare global {
  interface Window {
    wardrobeDesktop?: WardrobeDesktopApi;
  }
}

export {};
