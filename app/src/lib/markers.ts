/** How far along each task marker says a topic is, from 0 to 1. */
const TASK_PROGRESS: Record<string, number> = {
  'task-start': 0,
  'task-25%': 0.25,
  'task-50%': 0.5,
  'task-75%': 0.75,
  'task-done': 1
};

/** The progress a marker stands for, or null when it isn't a task marker. */
export const taskProgress = (marker: string): number | null => TASK_PROGRESS[marker] ?? null;

/**
 * SVG path of the mark inside a task's circle of radius 8: nothing yet, a slice
 * of pie from twelve o'clock, or a tick when done.
 */
export function taskPath(progress: number): string {
  if (progress <= 0) return '';
  if (progress >= 1) return 'M-3.6 0.2 L-1 2.8 L3.8 -2.6';
  const a = progress * 2 * Math.PI;
  const r = 5;
  const x = (r * Math.sin(a)).toFixed(2);
  const y = (-r * Math.cos(a)).toFixed(2);
  return `M0 0 V${-r} A${r} ${r} 0 ${progress > 0.5 ? 1 : 0} 1 ${x} ${y} Z`;
}
