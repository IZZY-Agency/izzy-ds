// Test input (Plan 4 Task 15): the app's entry, mounting one component.
import { createRoot } from 'react-dom/client';
import { SkipLink } from './SkipLink';

createRoot(document.getElementById('root')!).render(<SkipLink />);
