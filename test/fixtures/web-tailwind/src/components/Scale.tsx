// Test input for izzy-ds tests (Plan 4 Task 22, off-scale): Tailwind's default scale and plain class names. Not a real component.
import styles from '../styles/button.module.css';

export function Scale() {
  return (
    <div>
      <p className="p-4 font-semibold tracking-tight leading-10 md:p-4" />
      <p className="card btn p-inline-md p-[13px]" />
      <p className={styles.btn} />
    </div>
  );
}
