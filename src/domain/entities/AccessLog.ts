import { Entity } from './Entity';

export type AccessLogAction = 'read' | 'write';

/** Caminho de leituras sem sessão. Hoje só existe 'public_link'. */
export type AccessLogVia = 'public_link';

export interface AccessLogProps {
  id: string;
  /** Null quando a leitura veio de um link público (ver `via`). */
  actorUserId: string | null;
  /** Preenchido só quando não há ator: a leitura veio por este caminho. */
  via: AccessLogVia | null;
  professionalId: string | null;
  childId: string | null;
  resourceType: string;
  resourceId: string | null;
  action: AccessLogAction;
  createdAt: Date;
  /**
   * Nome de quem agiu, quando dá para resolver: o cuidador delegado ou o
   * profissional convidado por este responsável. Null quando o ator não é
   * nenhum dos dois — não há credencial de admin do Supabase neste serviço,
   * então um id solto não vira nome.
   */
  actorName: string | null;
}

export class AccessLog extends Entity<AccessLogProps> {

}
