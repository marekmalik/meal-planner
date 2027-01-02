/** Colors and font shared by the email and the web pages. test/design/tokens.test.ts holds them to WCAG 2.2 AA. */
export interface Palette {
  bg: string;
  /** Background of the day and section headings. */
  band: string;
  text: string;
  muted: string;
  novinka: string;
  actionBg: string;
  actionText: string;
  /** Outline of secondary buttons and form fields. */
  control: string;
  /** Decorative line between rows. */
  line: string;
}

export const LIGHT: Palette = {
  bg: '#ffffff',
  band: '#f1f4f1',
  text: '#1a1a1a',
  muted: '#555555',
  novinka: '#7a4f00',
  actionBg: '#14532d',
  actionText: '#ffffff',
  control: '#767676',
  line: '#d9d9d9',
};

export const DARK: Palette = {
  bg: '#1c1c1c',
  band: '#2a2f2b',
  text: '#f2f2f2',
  muted: '#bdbdbd',
  novinka: '#f0c674',
  actionBg: '#8fd6a3',
  actionText: '#10240f',
  control: '#8f8f8f',
  line: '#444444',
};

export const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
