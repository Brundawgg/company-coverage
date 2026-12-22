// Reads the sector settings. Every sector is one JSON file; no sector is named in code.
import { readdirSync, readFileSync } from 'node:fs';

const SECTORS_DIR = new URL('../config/sectors/', import.meta.url);

export function loadSectors(dirUrl = SECTORS_DIR) {
  const files = readdirSync(dirUrl).filter((name) => name.endsWith('.json')).sort();
  const orders = new Map();

  const sectors = files.map((file) => {
    let sector;
    try {
      sector = JSON.parse(readFileSync(new URL(file, dirUrl), 'utf8'));
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
    if (!/^[a-z0-9-]+$/.test(sector.id) || `${sector.id}.json` !== file) {
      throw new Error(`${file}: id "${sector.id}" does not match the file name`);
    }
    if (!Number.isInteger(sector.order) || sector.order < 1 || sector.order > 8) {
      throw new Error(`${file}: order must be a whole number from 1 to 8`);
    }
    if (orders.has(sector.order)) {
      throw new Error(`${file}: order ${sector.order} is already used by ${orders.get(sector.order)}`);
    }
    orders.set(sector.order, file);
    return sector;
  });

  // The home sector is the one shown at the root address.
  const homes = sectors.filter((sector) => sector.enabled && sector.home);
  if (homes.length !== 1) {
    const named = homes.map((sector) => `${sector.id}.json`).join(', ') || files.join(', ') || 'no sector files';
    throw new Error(`${named}: exactly one switched-on sector must have "home": true, found ${homes.length}`);
  }

  return sectors.sort((a, b) => a.order - b.order);
}
