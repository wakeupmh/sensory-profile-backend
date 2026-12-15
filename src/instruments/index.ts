import { Instrument } from './types';

// Registry of instruments Vela scores and accepts for NEW assessments.
// Licensed questionnaires (Perfil Sensorial 2, M-CHAT-R) were removed: assessments
// stored under those ids stay in the database and are read back unscored.
// A Map (not a plain object) so ids like "constructor" never resolve by accident.
const registry = new Map<string, Instrument>();

export function getInstrument(id: string): Instrument | undefined {
  return registry.get(id);
}

export function registerInstrument(instrument: Instrument): void {
  registry.set(instrument.id, instrument);
}

export function listInstruments(): Instrument[] {
  return [...registry.values()];
}

// Side-effect imports: each file calls registerInstrument() on load
import './atec';
