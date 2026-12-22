/**
 * Serializador mínimo de iCalendar (RFC 5545) para o feed de calendário.
 *
 * Só o necessário para os apps de calendário lerem eventos de horário:
 * VCALENDAR com eventos VEVENT em UTC ou de dia inteiro, sem VTIMEZONE nem recorrência.
 * Linhas terminam em CRLF e são dobradas a 75 octetos (RFC 5545 §3.1).
 */

export interface IcsEvent {
  /** Identificador estável do item, ex.: "appt-<uuid>@vela". */
  uid: string;
  start: Date;
  end: Date;
  /** Dia inteiro: vale o dia UTC de `start`, sem hora. */
  allDay?: boolean;
  summary: string;
}

export interface IcsCalendarOptions {
  prodId?: string;
  calName?: string;
  /** Instante de geração (DTSTAMP de cada evento). */
  now: Date;
}

/**
 * Escapa texto de propriedade: `\` primeiro, depois `;`, `,` e quebras de
 * linha (RFC 5545 §3.3.11). Retornos de carro são descartados.
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/\r/g, '');
}

/**
 * Dobra uma linha de conteúdo em trechos de no máximo 75 octetos UTF-8; as
 * continuações começam com um espaço. Nunca corta um caractere multibyte no
 * meio: um caractere que não cabe vai inteiro para a linha seguinte.
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  // Primeira linha: 75 octetos. Continuações: 74 (sobra o espaço inicial).
  let limit = 75;
  for (const ch of line) {
    const bytes = encoder.encode(ch).length;
    if (currentBytes + bytes > limit) {
      chunks.push(current);
      current = ch;
      currentBytes = bytes;
      limit = 74;
    } else {
      current += ch;
      currentBytes += bytes;
    }
  }
  chunks.push(current);
  return chunks.map((c, i) => (i === 0 ? c : ` ${c}`)).join('\r\n');
}

/** Data/hora em UTC no formato de iCalendar: 20260115T093000Z. */
export function formatIcsDateTime(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** Dia de calendário (UTC) no formato de iCalendar: 20260115. */
function formatIcsDay(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

function eventTimes(event: IcsEvent): string[] {
  if (!event.allDay) return [`DTSTART:${formatIcsDateTime(event.start)}`, `DTEND:${formatIcsDateTime(event.end)}`];
  // DTEND de dia inteiro é exclusivo: o dia seguinte (RFC 5545 §3.6.1).
  const next = new Date(event.start.getTime() + 24 * 60 * 60 * 1000);
  return [`DTSTART;VALUE=DATE:${formatIcsDay(event.start)}`, `DTEND;VALUE=DATE:${formatIcsDay(next)}`];
}

export function buildIcsCalendar(events: IcsEvent[], options: IcsCalendarOptions): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    `PRODID:${options.prodId ?? '-//Vela//PT-BR'}`,
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(options.calName ?? 'Vela')}`,
  ];
  const dtstamp = formatIcsDateTime(options.now);
  for (const event of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeIcsText(event.uid)}`,
      `DTSTAMP:${dtstamp}`,
      ...eventTimes(event),
      `SUMMARY:${escapeIcsText(event.summary)}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}
