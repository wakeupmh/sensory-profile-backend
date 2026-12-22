import { v7 as uuidv7 } from 'uuid';
import type { Pool } from 'pg';
import { pickAshore } from '../../domain/bottles/ashore';
import { NotFoundError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import type { CaregiverCheckInRepository } from '../../infrastructure/repositories/PgCaregiverCheckInRepository';
import { isLow } from './CaregiverCheckInService';

export const BOTTLE_MAX = 500;
const LIST_LIMIT = 500;
/** Um check-in difícil conta como "dia pesado" por dois dias. */
const HEAVY_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Sem o texto, de propósito: ele só sai quando a pessoa abre. */
export interface BottleView {
  id: string;
  createdAt: string;
  openedAt: string | null;
}

export interface BottleShelf {
  bottles: BottleView[];
  /** A garrafa que está na praia agora, se houver. */
  ashore: BottleView | null;
}

interface Row {
  id: string;
  created_at: Date;
  opened_at: Date | null;
}

const view = (r: Row): BottleView => ({
  id: r.id,
  createdAt: new Date(r.created_at).toISOString(),
  openedAt: r.opened_at ? new Date(r.opened_at).toISOString() : null,
});

/**
 * Os momentos bons que quem cuida guardou para si. Toda consulta usa o id da
 * PRÓPRIA pessoa: nem delegação nem equipe alcançam esta tabela.
 */
export class CarerBottleService {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly checkIns: Pick<CaregiverCheckInRepository, 'listSince'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(userId: string, body: unknown): Promise<BottleView> {
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new ValidationError('Escreva ou fale uma frase');
    if (text.length > BOTTLE_MAX) throw new ValidationError(`A garrafa leva até ${BOTTLE_MAX} caracteres`);
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO carer_bottles (id, user_id, body, created_at) VALUES ($1, $2, $3, $4)
       RETURNING id, created_at, opened_at`,
      [uuidv7(), userId, text, this.now()],
    );
    return view(rows[0]);
  }

  async shelf(userId: string): Promise<BottleShelf> {
    const { rows } = await this.pool.query<Row>(
      `SELECT id, created_at, opened_at FROM carer_bottles WHERE user_id = $1 ORDER BY created_at DESC LIMIT ${LIST_LIMIT}`,
      [userId],
    );
    if (rows.length === 0) return { bottles: [], ashore: null };
    const stamps = rows.map((r) => ({
      id: r.id,
      createdAt: new Date(r.created_at),
      openedAt: r.opened_at ? new Date(r.opened_at) : null,
    }));
    const ashore = pickAshore(stamps, this.now(), await this.isHeavy(userId));
    const bottles = rows.map(view);
    return { bottles, ashore: ashore ? (bottles.find((b) => b.id === ashore.id) ?? null) : null };
  }

  /** Abre: só aqui o texto sai. */
  async open(userId: string, id: string): Promise<BottleView & { body: string }> {
    const { rows } = await this.pool.query<Row & { body: string }>(
      `UPDATE carer_bottles SET opened_at = $3 WHERE id = $1 AND user_id = $2
       RETURNING id, body, created_at, opened_at`,
      [id, userId, this.now()],
    );
    if (!rows[0]) throw new NotFoundError('Garrafa');
    return { ...view(rows[0]), body: rows[0].body };
  }

  async remove(userId: string, id: string): Promise<void> {
    const result = await this.pool.query(`DELETE FROM carer_bottles WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!result.rowCount) throw new NotFoundError('Garrafa');
  }

  /** Dia pesado: a própria pessoa disse isso (check-in baixo ou "Hoje está difícil"). */
  private async isHeavy(userId: string): Promise<boolean> {
    const now = this.now();
    const [latest] = await this.checkIns.listSince(userId, new Date(now.getTime() - HEAVY_WINDOW_MS));
    if (latest && isLow(latest.level)) return true;
    const { rows } = await this.pool.query(`SELECT 1 FROM user_profiles WHERE user_id = $1 AND calm_until > $2`, [userId, now]);
    return rows.length > 0;
  }
}
