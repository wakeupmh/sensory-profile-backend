/**
 * "Garrafa ao mar": quando uma garrafa guardada chega à praia. Função pura.
 *
 * Só decide SE existe uma e qual. Nunca devolve o texto: a pessoa abre se
 * quiser, porque uma lembrança boa também pode doer num dia ruim.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Uma garrafa precisa de tempo no mar: antes disso ainda é só a lembrança de ontem. */
export const MIN_AGE_DAYS = 14;
/** Uma garrafa já aberta pode voltar, mas só depois de um bom tempo. */
export const REOPEN_AFTER_DAYS = 90;
/** Em dias comuns, uma por vez, com folga. Em dias pesados não há espera. */
export const QUIET_GAP_DAYS = 14;

export interface BottleStamp {
  id: string;
  createdAt: Date;
  openedAt: Date | null;
}

export function pickAshore(bottles: readonly BottleStamp[], now: Date, heavy: boolean): BottleStamp | null {
  const ago = (d: Date) => (now.getTime() - d.getTime()) / DAY_MS;

  const lastOpened = Math.min(...bottles.map((b) => (b.openedAt ? ago(b.openedAt) : Infinity)));
  if (!heavy && lastOpened < QUIET_GAP_DAYS) return null;

  const ready = bottles.filter(
    (b) => ago(b.createdAt) >= MIN_AGE_DAYS && (b.openedAt === null || ago(b.openedAt) >= REOPEN_AFTER_DAYS),
  );
  if (ready.length === 0) return null;

  // As nunca abertas primeiro; entre iguais, a mais antiga.
  return [...ready].sort(
    (a, b) =>
      Number(a.openedAt !== null) - Number(b.openedAt !== null) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  )[0];
}
