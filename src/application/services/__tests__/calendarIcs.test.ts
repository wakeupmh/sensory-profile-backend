import {
  buildIcsCalendar,
  escapeIcsText,
  foldIcsLine,
  formatIcsDateTime,
} from '../calendarIcs';

describe('escapeIcsText', () => {
  it('escapes backslash, semicolon, comma and newlines (backslash first)', () => {
    expect(escapeIcsText('a\\b;c,d')).toBe('a\\\\b\\;c\\,d');
    expect(escapeIcsText('linha 1\nlinha 2')).toBe('linha 1\\nlinha 2');
    expect(escapeIcsText('x\r\ny')).toBe('x\\ny');
    expect(escapeIcsText('x\ry')).toBe('x\\ny');
  });

  it('leaves plain Portuguese text and accents alone', () => {
    expect(escapeIcsText('Consulta · Ana Clara')).toBe('Consulta · Ana Clara');
  });
});

describe('foldIcsLine', () => {
  it('leaves lines of 75 octets or fewer untouched', () => {
    const line = 'a'.repeat(75);
    expect(foldIcsLine(line)).toBe(line);
  });

  it('folds longer lines at 75 octets, continuing with a leading space at 74 octets', () => {
    const folded = foldIcsLine('a'.repeat(160));
    const parts = folded.split('\r\n');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe('a'.repeat(75));
    expect(parts[1]).toBe(' ' + 'a'.repeat(74));
    expect(parts[2]).toBe(' ' + 'a'.repeat(11));
    // Unfolding restores the original text.
    expect(folded.replace(/\r\n /g, '')).toBe('a'.repeat(160));
  });

  it('never splits a multibyte character across lines and never exceeds 75 octets per line', () => {
    // "ç" and "·" are 2 and 2 octets in UTF-8; "ã" too. Use a mix that will not divide evenly.
    const line = 'Lembrete · ' + 'ção'.repeat(40);
    const folded = foldIcsLine(line);
    const physical = folded.split('\r\n');
    for (const [i, p] of physical.entries()) {
      const content = i === 0 ? p : p.slice(1);
      expect(Buffer.byteLength(content, 'utf8')).toBeLessThanOrEqual(i === 0 ? 75 : 74);
      // A valid UTF-8 round trip proves no character was cut.
      expect(Buffer.from(content, 'utf8').toString('utf8')).toBe(content);
    }
    expect(physical.map((p, i) => (i === 0 ? p : p.slice(1))).join('')).toBe(line);
  });
});

describe('formatIcsDateTime', () => {
  it('formats as UTC basic form without milliseconds', () => {
    expect(formatIcsDateTime(new Date('2026-01-15T09:30:00.123Z'))).toBe('20260115T093000Z');
  });
});

describe('buildIcsCalendar', () => {
  const now = new Date('2026-02-01T12:00:00Z');
  const event = {
    uid: 'appt-1@vela',
    start: new Date('2026-02-10T13:00:00Z'),
    end: new Date('2026-02-10T14:00:00Z'),
    summary: 'Consulta · Ana, com vírgula; e barra \\',
  };

  it('produces a VCALENDAR with the fixed headers, CRLF line endings and a trailing CRLF', () => {
    const ics = buildIcsCalendar([event], { now });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('\r\nPRODID:-//Vela//PT-BR\r\n');
    expect(ics).toContain('\r\nVERSION:2.0\r\n');
    expect(ics).toContain('\r\nCALSCALE:GREGORIAN\r\n');
    expect(ics).toContain('\r\nX-WR-CALNAME:Vela\r\n');
    // Every line break is CRLF: no bare LF.
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/\n/);
  });

  it('writes the event with stable UID, DTSTAMP, DTSTART/DTEND in UTC and escaped SUMMARY', () => {
    const ics = buildIcsCalendar([event], { now });
    expect(ics).toContain('BEGIN:VEVENT\r\nUID:appt-1@vela\r\nDTSTAMP:20260201T120000Z\r\n');
    expect(ics).toContain('DTSTART:20260210T130000Z\r\nDTEND:20260210T140000Z\r\n');
    expect(ics).toContain('SUMMARY:Consulta · Ana\\, com vírgula\\; e barra \\\\\r\n');
    expect(ics).toContain('END:VEVENT\r\nEND:VCALENDAR');
  });

  it('emits no events when there are none', () => {
    const ics = buildIcsCalendar([], { now });
    expect(ics).not.toContain('VEVENT');
    expect(ics).toContain('END:VCALENDAR');
  });
});
