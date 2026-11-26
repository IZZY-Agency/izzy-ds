// Test input (Plan 4 Task 13; README.md): the fixture project's own Storybook preview.
import type { Preview } from '@storybook/react-vite';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../src/i18n/en.json';
import enXA from '../src/i18n/en-XA.json';
import izzyDsDecorator from './izzy-ds.decorator';

void i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation: en }, 'en-XA': { translation: enXA } },
  interpolation: { escapeValue: false },
  initAsync: false, // the resources are inline: initialise before the first story renders, never show a key
});

const preview: Preview = {
  parameters: { a11y: { test: 'error' } },
  initialGlobals: { izzyBrand: 'fx', izzyTheme: 'light', izzyDir: 'ltr', locale: 'en' },
  decorators: [
    izzyDsDecorator,
    (Story, context) => {
      void i18n.changeLanguage(typeof context.globals.locale === 'string' ? context.globals.locale : 'en');
      return (
        <>
          <div translate="no" style={{ background: '#b00020', color: '#ffffff', padding: '4px 8px', font: 'bold 12px sans-serif' }}>
            FAKE DATA — test input
          </div>
          <Story />
        </>
      );
    },
  ],
};

export default preview;
