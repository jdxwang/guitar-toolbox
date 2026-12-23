/// <reference types="vite/client" />
import type { GuitarToolboxApi } from '../core/ipc';

declare global {
  interface Window {
    guitarToolbox: GuitarToolboxApi;
  }
}
