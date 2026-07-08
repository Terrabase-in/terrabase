import type { TerrabaseApi } from '../../shared/api';

declare global {
  interface Window {
    terrabase: TerrabaseApi;
  }
}

export {};
