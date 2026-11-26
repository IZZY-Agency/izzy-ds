// Test input (Plan 4 Task 13; README.md): a button whose text comes from the translation catalog.
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

export function Button({ style, disabled }: { style?: CSSProperties; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <button type="button" disabled={disabled} style={style}>
      {t('save')}
    </button>
  );
}
