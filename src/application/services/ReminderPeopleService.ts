import type { Pool } from 'pg';
import { ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { resolveChildOwner } from './childAccess';

export interface ReminderPerson {
  userId: string;
  /** Dono da criança não tem nome na lista: quem olha já sabe quem é. */
  name: string | null;
  role: 'owner' | 'caregiver';
  /** Compara com o `sub` REAL da requisição, mesmo sob delegação. */
  isMe: boolean;
}

/**
 * "Quem cuida disso": as pessoas que podem ser responsáveis por um lembrete
 * de uma criança — o dono e os cuidadores com convite aceito.
 *
 * Quem pode ver a lista é quem pode ver a criança (`resolveChildOwner`
 * recusa com 404 o resto). Quem pode ser escolhido é exatamente quem aparece
 * na lista: um id qualquer, de fora, não vira responsável.
 */
export class ReminderPeopleService {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async listPeople(childId: string, userId: string, actorUserId: string | undefined): Promise<ReminderPerson[]> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const { rows } = await this.pool.query<{ caregiver_user_id: string; caregiver_name: string }>(
      `SELECT caregiver_user_id, caregiver_name
         FROM caregiver_shares
        WHERE child_id = $1 AND accepted_at IS NOT NULL AND caregiver_user_id IS NOT NULL
        ORDER BY accepted_at ASC`,
      [childId],
    );

    const owner: ReminderPerson = {
      userId: ownerId,
      name: null,
      role: 'owner',
      isMe: ownerId === actorUserId,
    };
    const caregivers: ReminderPerson[] = rows.map((row) => ({
      userId: row.caregiver_user_id,
      name: row.caregiver_name,
      role: 'caregiver',
      isMe: row.caregiver_user_id === actorUserId,
    }));
    return [owner, ...caregivers];
  }

  /**
   * Recusa com 400 um responsável que não é uma das pessoas da criança. Vale
   * também para o dono da criança como responsável de si mesmo — ele está na
   * lista, então passa.
   */
  async assertAssignee(childId: string, userId: string, assigneeUserId: string): Promise<ReminderPerson> {
    const people = await this.listPeople(childId, userId, undefined);
    const person = people.find((p) => p.userId === assigneeUserId);
    if (!person) {
      throw new ValidationError('O responsável precisa ser uma pessoa que cuida desta criança');
    }
    return person;
  }
}
