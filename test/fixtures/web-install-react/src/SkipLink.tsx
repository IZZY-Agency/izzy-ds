// Test input (Plan 4 Task 15): one component, so the source stage has a TSX file and a stylesheet to check.
import en from './i18n/en.json';
import './skip-link.css';

export function SkipLink() {
  return (
    <a className="skip" href="#main">
      {en['nav.skipToMain']}
    </a>
  );
}
