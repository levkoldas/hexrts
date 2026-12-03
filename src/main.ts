import './style.css';
import { App } from './app';
import { loadPreferences } from './ui/preferences';

loadPreferences();

const app = new App();
if (import.meta.env.DEV) {
  (window as unknown as { __hexrts: unknown }).__hexrts = { app };
}
