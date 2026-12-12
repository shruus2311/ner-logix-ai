/// <reference types="vite/client" />

export function apiHeaders(): Record<string, string> {
  return import.meta.env.VITE_API_TUNNEL === 'ngrok' ? {'ngrok-skip-browser-warning': '1'} : {};
}
