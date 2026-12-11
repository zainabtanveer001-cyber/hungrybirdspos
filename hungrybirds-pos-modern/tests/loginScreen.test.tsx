import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LoginScreen } from '../src/components/LoginScreen';
import { PasswordInput } from '../src/components/PasswordInput';

const NOOP = () => {};

describe('LoginScreen password visibility toggle', () => {
  it('renders the login password field masked by default with an inline Show password eye button', () => {
    const html = renderToStaticMarkup(<LoginScreen onSignedIn={NOOP} />);
    const lowerHtml = html.toLowerCase();

    const inputPos = html.indexOf('id="loginPassword"');
    const togglePos = html.indexOf('aria-controls="loginPassword"');
    expect(inputPos).toBeGreaterThan(-1);
    expect(togglePos).toBeGreaterThan(inputPos);

    expect(lowerHtml).toContain('type="password"');
    expect(lowerHtml).toContain('autocomplete="current-password"');
    expect(html).toContain('pr-11');
    expect(html).toContain('password-input-no-native-reveal');

    const buttonStart = html.lastIndexOf('<button', togglePos);
    const buttonEnd = html.indexOf('</button>', togglePos);
    expect(buttonStart).toBeGreaterThan(-1);
    expect(buttonEnd).toBeGreaterThan(togglePos);

    const toggleSlice = html.slice(buttonStart, buttonEnd);
    expect(toggleSlice).toContain('type="button"');
    expect(toggleSlice).toContain('aria-label="Show password"');
    expect(toggleSlice).toContain('aria-pressed="false"');
    expect(toggleSlice).toContain('<svg');
  });

  it('switches PasswordInput between masked password mode and visible text mode with updated icon and aria state', () => {
    const maskedHtml = renderToStaticMarkup(
      <PasswordInput
        id="loginPassword"
        value="secret123"
        onChange={NOOP}
        visible={false}
        onToggleVisible={NOOP}
      />,
    );
    const visibleHtml = renderToStaticMarkup(
      <PasswordInput
        id="loginPassword"
        value="secret123"
        onChange={NOOP}
        visible
        onToggleVisible={NOOP}
      />,
    );

    expect(maskedHtml).toContain('type="password"');
    expect(maskedHtml).toContain('aria-label="Show password"');
    expect(maskedHtml).toContain('aria-pressed="false"');
    expect(maskedHtml).toContain('aria-controls="loginPassword"');

    expect(visibleHtml).toContain('type="text"');
    expect(visibleHtml).toContain('aria-label="Hide password"');
    expect(visibleHtml).toContain('aria-pressed="true"');
    expect(visibleHtml).toContain('aria-controls="loginPassword"');

    const maskedSvg = maskedHtml.slice(maskedHtml.indexOf('<svg'));
    const visibleSvg = visibleHtml.slice(visibleHtml.indexOf('<svg'));
    expect(maskedSvg).not.toBe(visibleSvg);
  });
});
