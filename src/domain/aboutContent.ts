import { z } from 'zod';

const item = z.string().trim().min(1).max(300);
const list = z.array(item).max(30).default([]);

/** Conteúdo da página "Quem eu sou": uma frase de abertura e seis listas curtas. */
export const aboutContentSchema = z.object({
  intro: z.string().trim().max(600).default(''),
  likes: list,
  calms: list,
  bothers: list,
  communication: list,
  helps: list,
  important: list,
});
export type AboutContent = z.infer<typeof aboutContentSchema>;
