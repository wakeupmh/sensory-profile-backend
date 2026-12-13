import { renderVelaEmail, escapeHtml } from '../infrastructure/email/velaLayout';

describe('renderVelaEmail', () => {
  const base = {
    heading: 'Olá, <Ana>!',
    paragraphs: ['Convite de "Bia" & equipe'],
    items: ['<script>x</script> — 17/06/2024'],
    reason: 'Você recebeu porque ativou lembretes.',
  };

  test('escapes user-provided values in HTML', () => {
    const { html } = renderVelaEmail(base);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('Olá, &lt;Ana&gt;!');
    expect(html).toContain('Convite de &quot;Bia&quot; &amp; equipe');
    expect(escapeHtml(`'`)).toBe('&#39;');
  });

  test('renders one primary button with the link', () => {
    const { html, text } = renderVelaEmail({
      ...base,
      button: { label: 'Abrir', url: 'https://app.example.com/x?a=1&b=2' },
    });
    expect(html).toContain('href="https://app.example.com/x?a=1&amp;b=2"');
    expect((html.match(/<a /g) || []).length).toBe(1);
    expect(text).toContain('Abrir: https://app.example.com/x?a=1&b=2');
  });

  test('drops non-http button links', () => {
    const { html } = renderVelaEmail({ ...base, button: { label: 'X', url: 'javascript:alert(1)' } });
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<a ');
  });

  test('plain-text alternative keeps content raw and has the footer', () => {
    const { text, html } = renderVelaEmail({ ...base, outro: ['Até logo.'] });
    expect(text).toContain('Olá, <Ana>!');
    expect(text).toContain('- <script>x</script> — 17/06/2024');
    expect(text).toContain('Até logo.');
    expect(text).toContain('Enviado com cuidado pela Vela');
    expect(text).toContain('Você recebeu porque ativou lembretes.');
    expect(html).toContain('Vela');
    expect(text).not.toMatch(/<td|<p/);
  });
});
